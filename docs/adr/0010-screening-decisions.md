# ADR 0010: Screening decisions are an audited human worksheet, not a score

## Status

Accepted, 2026-12-06.

## Context

The platform had screening tables before it had a screening decision. The pre-T1.7 code at commit `2df01f80` exposed the problem clearly:

- `backend/src/services/screeningDecision.service.ts:136-146` compared monthly income with `1000 * maxRentToIncome` instead of comparing rent with income. With a `0.30` maximum, the test was `income >= 300`, so it passed almost every applicant and never looked at the rent.
- The same function read the eviction maximum but only added a prose string (`:148-150`), never counted evictions, and reduced the criminal policy to another prose string (`:152-154`).
- It converted a 0–2 point tally into `RECOMMENDED` or `REJECTED` and an `APPROVED`/`DENIED` status at `:156-157`; the function was unrouted, so no record was written, but any future caller would have produced an adverse decision without a human, a rationale, or the FCRA notice sequence.
- No controller or route called `assessApplicant`; the only backend “screening logic” was unrouted.
- `backend/src/controllers/applicationController.ts:218-250` accepted any `ApplicationStatus` and wrote it, so an application could be `REJECTED` with no report, criteria, decision, or notice.
- `backend/src/services/adverseAction.service.ts:30-67` created a pre-adverse notice from request-body fields without loading the report or requiring a denial.
- The dashboard's `TenantScreening.tsx` displayed hardcoded applicants (`:57-105`), and `screeningWorkflow.ts` generated a random risk score. Neither touched the API.

The Phase 1 guardrails added versioned criteria, consent, one report per application, one decision per report, staged notices, and audit rows ([ADR 0001](0001-compliance-guardrails.md)). They did not add a worksheet, and the screening service still had the inverted rule and the automatic rejection. T1.7 had to decide what a screening decision is before adding UI or an aggregate report.

## Decision

1. **The worksheet is a decision aid, not a score.** Five factors are evaluated against the pinned criteria: `CREDIT_SCORE`, `RENT_TO_INCOME`, `EVICTIONS`, `CRIMINAL_RECORD`, and `INCOME_VERIFICATION`. Each factor gets `PASS`, `FAIL`, `REVIEW`, or `UNKNOWN`, and the worksheet returns `MEETS_CRITERIA`, `MANUAL_REVIEW`, `INSUFFICIENT_DATA`, or `NO_WRITTEN_CRITERIA`. A `FAIL` or an unreadable fact produces `MANUAL_REVIEW`; no worksheet result is `REJECTED`. There is no weighted total and no rank. The code is `backend/src/services/screeningEvaluation.service.ts`.

2. **The human decision record is immutable and separate from `Application.status`.** `ScreeningDecisionRecord` is one row per report, enforced by a unique `screeningReportId`. It stores the decision, rationale, criteria id, actor, timestamp, evaluation version, the full worksheet JSON, and the derived reason codes. There is no update, delete, or upsert path. A second insert is a 409. The decision never changes the application status; the status guard only refuses an invalid status change. This keeps “what the reviewer decided” distinguishable from “what happened to the application,” which may change later for unrelated reasons.

3. **A denial must cite a published criterion and a rationale.** `REJECTED` requires a non-empty rationale and at least one `adverseReason` from the worksheet. If the worksheet has no adverse reason, the service refuses the denial with 409. This prevents a denial of an applicant who met every written standard and makes the notice's reason codes reproducible from the evaluation. The rule is enforced in the service, not only the controller.

4. **Criminal history is `REVIEW`, never `FAIL`, and a denial needs an individualized assessment.** One or more reported records produce `REVIEW` with the HUD-oriented detail that the factor never rejects automatically. A `REJECTED` decision on a report with criminal history also requires a non-empty `individualizedAssessment`. The platform does not apply a criminal matrix; the human must consider nature, recency, relevance, and mitigation. The policy remains prose on `ScreeningCriteria`, so this is a procedural guardrail, not substantive HUD compliance.

5. **A pre-adverse notice requires a recorded denial reviewed by a different operator.** `POST /api/compliance/adverse-action/pre-adverse` resolves the report, requires the report's application and rental to match the request, requires a `REJECTED` decision on that report, and requires that decision to carry `reviewedById`/`reviewedAt` from a user other than `decidedById`. It copies `reasonCodes` from the decision instead of accepting them from the body, and records the issuing user from the JWT. The default dispute window is five days, constrained to 1–30. This closes the old path where a notice could exist without any adverse decision, and the newer path where the decider alone could issue it.

6. **The aggregate report is a rule-application audit, not a protected-class analysis.** The report reads the stored decision snapshots, not today's rules, and groups by criteria version, factor status, and reason code. It counts FCRA follow-through (denials without a pre-adverse notice, open windows, missing final notices). It labels protected-class data `NOT_COLLECTED`, warns below five decisions, and says in every response that it cannot establish disparate impact and is not a legal conclusion. It is not a statistical test and must not be presented as one.

7. **Rent-to-income is rent divided by income, compared with a maximum share.** `maxRentToIncome = 0.30` means “rent may be at most 30% of monthly income.” The evaluation compares the unrounded `rent / monthlyIncome` with `maxRentToIncome` and rounds only for display. With rent `$2,000` and income `$7,000`, the raw ratio is `0.2857…` and the factor passes. With income `$5,000`, the ratio is `0.40` and fails. A raw ratio of `0.3001` fails even though it displays as `0.30`. The field is never multiplied by 1000 and never treated as an income multiple.

8. **The server snapshots the worksheet for audit, and the decision endpoint recomputes it.** A client cannot submit its own evaluation. The decision service loads the report and its criteria, recomputes the worksheet, validates the decision against the recomputed adverse reasons, and stores the snapshot and `evaluationVersion` with the decision. The aggregate reads the snapshot so a historical decision is described by the worksheet stored with it, not by a later rule change.

9. **No automatic status mutation.** Neither the worksheet nor the decision endpoint changes `Application.status`. The operator makes a separate status update. Application creation now deletes any body `status` and writes `PENDING` explicitly (`backend/src/controllers/applicationController.ts:153-168`), so a caller cannot seed an already-rejected application. On update, if the application has a report and the requested status is `REJECTED`, the update is refused unless the report has a `REJECTED` decision. This preserves the distinction between a screening recommendation and an application outcome and prevents a status update from standing in for a decision, which the old controller allowed.

10. **Tenancy is resolved by the application path, not by body identifiers.** The list route takes `rentalId` and calls `requireRentalAccess`. The case and decision routes take `applicationId`, resolve the application's rental, and then apply the same check. The report-pull route (`POST /api/background-checks`) does the same through `rentalIdFromApplication`, so a manager outside the rental is refused before any provider call. It also refuses a second pull once a decision exists, and it resolves the criteria from the application pin (falling back to active only when the application predates pinning), so the report is evidence for the decision's criteria version rather than today's policy. On the application-scoped routes, the report is loaded through the application path; a report id in the body is not accepted. There is no public screening route. Applicants can read only their own notices through the compliance notice route.

11. **Two workflow gates require a second user id, not a second role.** A criteria version is always created inactive and unapproved; `POST /api/compliance/screening-criteria/:id/approve` stamps `approvedById`/`approvedAt` from the JWT, refuses the author, and activation refuses any version without that approval. A `REJECTED` decision gains `reviewedById`/`reviewedAt`/`reviewNote` through `POST /api/screening/:applicationId/decision/review`, which refuses the decider and any non-denial. Both actions append to `AuditEntry` and `FairHousingAudit`. The rule compares user ids, so any other operator with rental access can fill either role; it is a workflow control against unilateral action by one account, not a role model or a segregation-of-duties guarantee. Direct database writes bypass both gates.

## Consequences

Positive:

- The inverted rent test is gone. A rent that consumes 40% of income now fails a 30% maximum, and a rent that consumes 29% passes.
- Eviction counts are actually compared with the maximum; criminal history goes to review instead of an unstructured prose note that neither passed nor failed.
- A denial is reconstructible: report, criteria version, worksheet snapshot, reason codes, rationale, actor, and timestamp are all persisted.
- The worksheet never rejects, so the platform cannot auto-deny an applicant from a score or a malformed payload.
- The decision and the application status are separate, so a later status change does not rewrite the screening record and a decision cannot be mistaken for a status change.
- A pre-adverse notice is tied to a real denial, the correct application, the correct rental, the decision's reason codes, and an independent review. Neither the criteria author nor the decider can complete the chain alone.
- Criteria approval and denial review are durable events in both audit stores, so “who let this policy go live” and “who confirmed this denial” are answerable.
- The aggregate can show which written criteria and factors were applied, and where the FCRA notice trail is incomplete, without pretending to measure protected-class impact.
- The server-side snapshot and recomputation make the decision record resistant to client tampering and to later rule changes.

Negative:

- A human must decide every case. The workflow is slower than an auto-reject and depends on reviewer training and consistency.
- There is no real consumer reporting agency integration. `backgroundCheck.service.ts:31` and `:41` are hardcoded TransUnion and Experian endpoints, not a supported consumer-reporting integration, so the report row is not live bureau data.
- The human can override the worksheet. A `RECOMMENDED` against a `FAIL` is allowed with a rationale; the platform records the override but does not ensure it is wise or lawful.
- The individualized assessment is free text and can be conclusory. The guard checks presence, not quality.
- Immutability has no correction path. A wrong decision cannot be edited or superseded; a decided report cannot be re-run, and `ScreeningReport.applicationId` is unique. A correction must be modeled as a new record (for example a superseding decision with its own audit trail), which needs design and a reviewed migration.
- The aggregate's FCRA counters have narrow definitions: `deniedWithoutPreAdverseNotice` fires when there is no `PRE_ADVERSE`-stage notice (including an `ADVERSE`-only report or no notices at all), `deniedWithOpenDisputeWindow` requires a `PRE_ADVERSE` notice with a non-null deadline still in the future, and a past or null deadline falls into `deniedWithoutFinalNotice`. A denial with no notices is counted in both the no-pre-adverse and no-final counters; they answer different questions. Read them as workflow checks, not as a complete FCRA audit.
- The minimum cohort of five is a warning, not a power calculation. Rates are unstable and the report still displays them.
- The platform does not collect protected-class data, so it cannot detect disparate impact even if one exists.
- No notice delivery, FCRA summary of rights, report copy, or retention schedule is implemented. Second-person control exists but is only a different-user-id check: it has no compliance role, no correction or delegation path, and a single-operator rental cannot activate new criteria or issue a pre-adverse notice.
- The status guard is update-only and report-dependent. Creation now forces `PENDING`, but an update to an application with no report can still set `REJECTED`, and rows created before the change are not repaired.
- Legacy reports without criteria cannot be decided; the case file returns `evaluationIssue` and the decision route returns 409.
- The older compliance guide still claims no code compares a report with criteria and that no endpoint returns report contents; both statements are stale.
- The legal sufficiency of the consent, notice content, timing, criminal-history process, retention, and aggregate report remains a counsel question.

## Rejected alternatives

- **Credit-score-only auto-reject.** Rejected because it collapses a multi-factor policy into one number, ignores rent-to-income and eviction criteria, and produces an adverse decision without a human, a rationale, or the FCRA notice sequence. It is also the behavior that produced the old `overallScore >= 2` bug.
- **Infer protected class and compute a disparate-impact score.** Rejected. Inference from names, addresses, or proxies is unreliable, legally risky, and would create the very protected-class dataset the platform deliberately does not hold. A real analysis needs protected-class data supplied under a lawful basis and a statistician, not a heuristic.
- **Recompute old decisions with the current rules.** Rejected because it would rewrite history and make the aggregate describe today's code rather than the worksheet the reviewer saw. The decision stores its evaluation snapshot and version; historical decisions without a snapshot are counted but excluded from the factor breakdown.
- **Extend the generic report engine (`GeneratedReport`, `ReportTemplate`, `ReportVersion`).** Rejected for the same reason as in ADR 0001: those are unrelated legacy models, not present in the active Prisma schema, and a generic template engine does not fit immutable per-type compliance events.
- **Keep the old score and add a rationale field.** Rejected. The defect was the automatic adverse outcome, not the absence of a text box. Retrofitting a rationale onto the score would preserve the inverted rent rule, the ignored eviction count, and the auto-reject.
- **Let the decision endpoint change `Application.status`.** Rejected. A screening decision and an application outcome are different facts with different lifecycles. Automating the status change would make an approval or denial harder to correct and would hide the operator's separate decision.
- **Rely on rental tenancy alone for screening governance.** Rejected. Tenancy answers “may this operator touch this rental,” not “should one operator both write the policy and deny under it, or both deny and issue the notice.” Two id comparisons are the smallest control that makes unilateral action visible without inventing a role model the product does not have.
- **Make the decision record mutable so mistakes can be fixed in place.** Rejected. An editable adverse decision destroys the audit trail and makes it impossible to prove what the applicant was told. The cost is the absence of a correction workflow, which is recorded as a gap rather than solved by mutation.
- **Treat `maxRentToIncome` as an income multiple (income >= 1000 × threshold).** Rejected. It is a maximum share of income, and the old test was both mathematically wrong and unrelated to the actual rent.

## Related

- [Tenant screening decisions](../SCREENING.md) — operator and engineering guide.
- [Compliance guardrails: operator guide](../COMPLIANCE_GUARDRAILS.md) — criteria, consent, notices, audit.
- [ADR 0001: Compliance guardrails](0001-compliance-guardrails.md) — the Phase 1 layer this builds on.
- [ADR 0007: Lease e-signature](0007-lease-esignature.md) — the evidence-and-audit pattern.
- [ADR 0009: Rent collection ledger](0009-rent-collection.md) — the adjacent Phase 2 ledger.
