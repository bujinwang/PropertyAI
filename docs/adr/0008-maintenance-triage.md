# ADR 0008: Deterministic maintenance triage

## Status

Accepted, 2026-12-05.

## Context

Tenants describe faults in unstructured text. The product already had three
partial answers: an unauthenticated LLM categorization service, a vendor router
with mismatched specialty and service-area assumptions, and a one-shot work-order
creation path. None of them persisted why a request was treated as urgent, and
none of them required a human decision before a vendor was assigned.

The target segment is small and mid-size landlords and property managers. For
them, a missed gas leak or a flooded unit is the failure that matters, and an
operator needs to be able to justify a dispatch after the fact.

## Decision

1. **Rules, not a model, decide severity and category.** The rule set is a
   constant with ids and a version. The same text always produces the same
   result, and the evidence is stored with the result.
2. **The highest matched severity wins.** Urgency is not a score that can be
   averaged away by a calm description.
3. **Recommended priority is separate from request priority.** Triage does not
   mutate the request; dispatch copies the recommendation onto the work order.
4. **Vendor ranking is a transparent weighted sum** over specialty, service area,
   rating, workload, and rate. The component facts and reasons are persisted, not
   just the final order.
5. **Only available vendors are candidates.** Availability is re-checked at
   dispatch time, including for an explicit operator override.
6. **One triage row per request, with `requestUpdatedAt`.** Re-running replaces
   the row; a stale result is detectable by comparing the stored timestamp with
   the request's current `updatedAt`.
7. **Dispatch requires a human action and cannot happen from a GET.** Triage and
   dispatch are separate POSTs; the dashboard never auto-dispatches.
8. **Dispatch creates one work order and one assignment in one transaction.**
   The unique constraint on `WorkOrder.maintenanceRequestId` is the concurrency
   guard; a losing request receives the same 409 as a sequential duplicate.
9. **Triage is operator-only.** Residents can read their own request through the
   existing CRUD routes, but the vendor bench, rates, and workload are not part
   of a resident's view.
10. **Audit writes are best-effort.** An audit outage does not block triage or
    dispatch; the work order, not the audit row, is the record that a dispatch
    happened.

## Consequences

Positive:

- An operator can answer “why was this an emergency?” with rule ids and matched
  text, not a prompt.
- The same request produces the same classification across workers and restarts.
- Vendor recommendations can be challenged component by component.
- The unique work-order key closes the double-dispatch race without a lock.

Negative:

- Keyword rules miss negation and paraphrase; “no gas smell” is treated as a gas
  smell. The chosen failure direction is over-escalation, not under-escalation.
- The rules do not learn from operator corrections.
- Service-area matching is literal string comparison; roster data quality
  directly changes ranking quality.
- Re-triaging overwrites the previous row, so the table is not a trend history.
- The old categorization endpoint remains unauthenticated and is not replaced by
  this work.

## Rejected alternatives

- **LLM classification with a JSON schema.** Rejected for v1 because a prompt can
  be argued with, the model can be unavailable, and the product would still need
  rules for the emergency floor. A model may later propose a category, but it
  should not be able to downgrade a safety rule.
- **Automatic dispatch on EMERGENCY.** Rejected because vendor availability,
  access arrangements, and after-hours coverage are not encoded, and an
  automated assignment is hard to undo.
- **Reusing `smartRouting.service.ts`.** Rejected because its specialty and
  service-area assumptions do not match the seeded vendor data, and fixing it in
  place would silently change an existing surface used elsewhere.
- **Storing only the final vendor.** Rejected because an unexplained ranking is
  not reviewable; the candidate list and reasons are the product.
- **Blocking dispatch on a stale triage.** Rejected because an emergency may need
  action before re-triaging; the UI warns and the audit records what was used.
