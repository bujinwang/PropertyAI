# ADR 0009: Rent collection ledger

## Status

Accepted, 2026-12-05.

## Context

Rent collection previously had no ledger. A daily reminder job read `Lease.renewalDate` and `Lease.rentAmount`, emailed every active lease every day, and never created a charge, read a payment, or knew about a partial payment. The platform already had a generic `Transaction` table and hosted Stripe Checkout, but neither was connected to a per-lease monthly obligation. The old QuickBooks/Xero accounting stub had been deleted in `6bd66e54` because it had no callers, so there was no accounting system to extend.

Property managers need to generate a month's rent, record offline payments, waive a charge with a reason, see who owes what, and hand a CSV to accounting. Tenants need to see their own balance and pay by card. The design had to preserve the existing JWT tenancy model, avoid storing card data, and remain honest about the accounting and compliance work it does not do.

## Decision

1. **Model a charge per lease-month, with a unique key and an amount snapshot.** `RentCharge` is unique on `(leaseId, periodStart)`. `amountDue` is captured from `Lease.rentAmount` at generation and is not rewritten when the lease rent later changes. Idempotent generation uses `createMany({ skipDuplicates: true })`.

2. **Bill partial months pro rata.** A lease that starts or ends mid-month is billed for its active days, with the lease end date treated as inclusive. A mid-month start also moves `dueDate` to the start date. This avoids charging a full month for a move-in on the 16th while keeping one row per lease-month.

3. **Store status, derive outstanding.** `OPEN`, `PARTIAL`, `PAID`, `WAIVED`, and `VOID` are stored on the charge and recomputed from the amounts on every successful payment. Outstanding is always derived as `max(0, amountDue - amountPaid)`, except that waived and void charges are zero. A 0.005 tolerance absorbs floating-point noise.

4. **Expose `/api/rent` with two different tenancy paths.** Operators (`ADMIN`, `PROPERTY_MANAGER`, `OWNER`) use the rental-scoped ledger, generation, payment, waiver, and CSV routes. Residents use `GET /my`, which filters on `RentCharge.tenantId`, and `POST /charges/:id/checkout`, which admits the charge's tenant or an operator with rental access. Missing resources return 404; out-of-scope resources return 403.

5. **Use hosted Stripe Checkout, card only, with one live pending attempt per charge.** The server creates a Checkout session for the outstanding amount in cents and stores the session ID, URL, and expiry. A migration-only partial unique index permits one `PENDING` `RentPayment` per charge, and a simultaneous insert loses with 409 `CHECKOUT_IN_PROGRESS`. A row without a stored URL reserves the charge for five minutes; a concurrent request gets 409 rather than stealing it, and only a row older than that is treated as crashed and superseded. The provider call carries `idempotencyKey = rent-checkout-<paymentId>`. Unconfigured Stripe is 503 `PAYMENTS_NOT_CONFIGURED`; a provider failure is 502 `PAYMENT_PROVIDER_UNAVAILABLE`, expires any created session, and marks the attempt `FAILED`. Sessions expire after 31 minutes, one minute above Stripe's 30-minute minimum. This is a reservation protocol, not a lock held across the provider call.

6. **Reconcile webhooks under a charge lock, idempotent by payment status, and never apply more than is owed.** `checkout.session.completed` and `async_payment_succeeded` are applied only when Stripe reports paid or no payment required. The transaction locks the charge `FOR UPDATE`, re-reads the payment, and claims it only if it is not already `SUCCEEDED`. The winner applies `min(payment.amount, outstanding)`, stores the applied portion in `appliedAmount`, records the remainder in an overpayment note, recomputes status, and writes a `RENT_PAYMENT` `Transaction` for the full cash received. `expired` and `async_payment_failed` mark the pending attempt `FAILED`. Signature verification uses the raw request body and `STRIPE_WEBHOOK_SECRET`; invalid signatures are 400 and reconciliation failures are 500 so Stripe retries.

7. **Record manual payments and waivers inside row-locked transactions.** Manual payments accept cash, check, bank transfer, card, or other, reject overpayment beyond the outstanding balance, set `appliedAmount = amount`, and write both `RentPayment` and `Transaction`. Waivers require a reason, apply only to open or partial charges, preserve payments already collected, and mark pending checkouts `FAILED`. Both paths lock the charge first, so a manual payment and a waiver cannot interleave, and both ask the provider to expire superseded sessions after commit.

8. **Audit ledger mutations, but do not pretend the audit is complete.** Generation, manual payment, successful Stripe payment, and waiver write `AuditEntry` rows with `actionType = 'RENT_LEDGER'`. Audit writes are best-effort and happen after the business transaction. Generation, manual payments, and waivers record the acting user in `AuditEntry.userId`; manual payments also duplicate it in `details.recordedBy`. Stripe webhook reconciliation has no human actor and leaves `userId` null.

9. **Export CSV with a hard ceiling and formula neutralization.** The export has 12 fixed columns, reuses the ledger's tenancy predicate, orders by due date, and takes at most 10,000 rows. Every cell is quoted, internal quotes are doubled, and a leading `=`, `+`, `-`, or `@` is prefixed with an apostrophe. The cap is silent and the guard does not cover tab or carriage return.

10. **Give operators a page and tenants a screen.** `/rent-collection` shows filters, totals, the ledger table, record-payment and waiver dialogs, payment links, and CSV download. The tenant app's `Payments` screen reads `/my`, shows balances and statuses, and opens hosted Checkout. The tenant dashboard card was not migrated and still shows mock rent data.

11. **Drive reminders from the ledger.** The daily job selects `OPEN` or `PARTIAL` charges due within three days or already overdue, emails the outstanding amount, and stamps `lastReminderAt` for a 72-hour cooldown. It does not provide opt-out, in-app notification, SMS, a payment link, or a delivery record beyond the stamp.

12. **Explicitly exclude trust accounting, live QuickBooks/Xero sync, autopay, rent ACH, late fees, statements, receipts, refunds, charge editing, and voiding.** These are separate products or jurisdictions, and none of them is implemented by this ledger.

## Consequences

Positive:

- One row per lease-month makes generation idempotent and gives every payment a stable target.
- The amount snapshot and partial-month proration make historical balances reproducible instead of recomputing them from a mutable lease.
- Tenants can self-serve card payment without card data entering this application.
- Manual payments and waivers share the same row locks and money trail as online payments.
- The partial unique index prevents two simultaneous `PENDING` inserts and makes the database, not application code, the arbiter of that race; the five-minute reservation window covers a request still waiting on the provider.
- Webhook replays do not add money twice while the payment is already `SUCCEEDED`.
- `appliedAmount` caps a superseded session at the outstanding balance, so the ledger can no longer overpay a charge even when the provider collects twice.
- The CSV is a usable accounting handoff without exposing an unbounded export.

Negative:

- A stale Stripe session that still completes after a manual payment charges the tenant twice. The ledger records the cash but applies only the outstanding balance and has no automatic refund or credit-balance account.
- Checkout creation is a reservation protocol, not a lock across the provider call. A provider request that stays open past five minutes can still be superseded; the ledger remains safe but two sessions can exist.
- If Stripe creates a session and the local save fails, the code tries to expire it; if expiry also fails, the session ID is lost and a later payment cannot be matched, so the webhook returns 200 without touching the ledger.
- Idempotency is keyed on payment status, not Stripe event ID. There is no processed-event ledger, and a `stripePaymentIntentId` conflict can make the webhook return 500 repeatedly.
- There is no scheduled expiry job. Missed expiry events leave pending rows until the next checkout or webhook.
- The partial unique index exists only in the migration, not in `schema.prisma`, so a schema-push workflow loses the guarantee.
- Audit rows are best-effort, outside the transaction, and Stripe-origin payment rows have no actor.
- CSV exports silently truncate above 10,000 rows and the formula guard is incomplete.
- Operator and tenant views have no pagination; `/my` is fixed at 200 rows and ledger totals cover only the returned page.
- Portfolio-wide generation is supported by the API but disabled in the operator page.
- Reminders are server-local, can duplicate across instances, cap at 500 per run, have no opt-out, and repeat overdue charges every 72 hours.
- The tenant dashboard still shows mock rent data.
- `DASHBOARD_URL` is documented in `.env.example`, but an unset value falls back to `http://localhost:3002`, which is wrong in production.

## Rejected alternatives

- **Use `Transaction` as the rent ledger.** `Transaction` is a money-movement log. It has no per-lease-month uniqueness, due date, waiver state, or outstanding balance. Rent needs an obligation separate from its payments.
- **Keep reminders keyed to `Lease.renewalDate`.** That is a renewal date, not a due date, and the old job emailed every active lease every day with no memory.
- **Build the QuickBooks/Xero sync now.** The deleted stub had no callers or working credentials, and the accounting contract is not defined. CSV is the honest interim handoff.
- **Add autopay, rent ACH, or late fees in this release.** Each changes the money model and the compliance surface. Card-only hosted Checkout is the smallest defensible first step.
- **Enforce one pending checkout only in application code.** Two concurrent requests can both pass a read-then-insert check. The partial unique index makes the database the arbiter.
- **Expire checkouts with a cron job instead of provider webhooks.** Stripe's expiry event is authoritative. A cron would add distributed scheduling without fixing missed events.
- **Model trust accounts or escrow balances.** That is a separate product with jurisdiction-specific rules; this ledger records receivables, not client funds.
