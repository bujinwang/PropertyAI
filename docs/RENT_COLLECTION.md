# Rent collection ledger: operator guide

This document describes what shipped. It is not a product brief.

Every statement below is derived from the code named in each section. Where the implementation and the design brief disagree, the code is described and the difference is called out in section 12. The ledger identifies itself as `RENT_LEDGER_VERSION = '1.0.0'` (`backend/src/services/rentLedger.service.ts:26`).

Base paths:

- Operator and tenant ledger APIs: `/api/rent` (`backend/src/app.ts:191`).
- Stripe webhook: `POST /api/payments/webhooks` (`backend/src/routes/paymentRoutes.ts:63`).

## 1. What this replaces, and what it does not

Before this change, `backend/src/services/rentCollection.service.ts` was a reminder-only job. It ran daily at midnight server time from `backend/src/index.ts:44` and:

- selected `Lease` rows with `status = ACTIVE` and `renewalDate >= today`, excluding leases with a null `renewalDate`;
- computed the day difference from `Lease.renewalDate`, which is a lease renewal date, not a rent due date;
- emailed `lease.User.email` the full `lease.rentAmount`, not the outstanding balance;
- used the subjects "Upcoming Rent Payment Reminder", "Urgent: Rent Payment Overdue", and "Rent Payment Due Soon" (it did not await the send calls); and
- had no memory. Every active lease was emailed every day, with no deduplication, audit entry, retry policy, opt-out, or in-app notification.

It did not create rent charges, read rent payments, know about partial payments or waivers, write a transaction, or produce a receipt. The `>= today` filter also meant the overdue branch was effectively reachable only on the due day itself.

The replacement job is ledger-driven. It reads `RentCharge` rows directly, emails the outstanding amount, and stamps `RentCharge.lastReminderAt` so one charge is not emailed again for 72 hours. Section 10 describes it precisely.

## 2. The ledger model

### 2.1 One charge per lease-month

`RentCharge` is the monthly obligation. The database enforces one row per lease per month with `@@unique([leaseId, periodStart])` (`backend/prisma/schema.prisma:1157-1183`; index at `backend/prisma/migrations/20261205171000_add_rent_ledger/migration.sql:61`).

| Field | Meaning |
| --- | --- |
| `leaseId`, `rentalId`, `tenantId` | Denormalized identifiers captured at generation time. |
| `periodStart`, `periodEnd` | First instant of the UTC month and first instant of the next UTC month. `periodEnd` is exclusive. |
| `dueDate` | `periodStart`, except that a lease starting mid-month gets its `startDate` as the due date. |
| `amountDue` | Snapshot of the obligation, rounded to cents. |
| `amountPaid` | Cumulative successful payments, rounded to cents. |
| `status` | `OPEN`, `PARTIAL`, `PAID`, `WAIVED`, or `VOID`. |
| `description`, `waivedReason` | Human-readable context. |
| `lastReminderAt` | Last successful reminder stamp. |

`amountDue` is a snapshot of `Lease.rentAmount` at generation. Re-running generation does not update an existing charge, so changing the lease rent does not rewrite history (`backend/src/services/rentLedger.service.ts:292-318`).

Generation selects leases that are `ACTIVE` and overlap the month: `startDate < periodEnd` and `endDate >= periodStart`. With no `rentalId`, the caller's rental scope is applied. A lease that starts or ends mid-month is billed pro rata by active days:

```text
activeDays = days from max(lease.startDate, periodStart)
             to min(lease.endDate + 1 day, periodEnd)
amountDue  = round(rentAmount × activeDays / daysInMonth)
```

The lease end date is inclusive, so one day is added before clamping. At least one day is always billed. A mid-month start also moves `dueDate` to the lease start, and the description becomes `Rent for YYYY-MM (N of M days)` (`backend/src/services/rentLedger.service.ts:292-318`). Example from the suite: a 31-day January lease starting on the 16th at $3,100 bills $1,600 for 16 days and is due on the 16th.

Generation uses `createMany({ skipDuplicates: true })`, then re-reads the month's charges. It is not wrapped in one transaction. It writes `RENT_CHARGE_GENERATED` only when at least one row was created; for a portfolio-wide run the audit `entityId` is the literal pseudo-entity `PORTFOLIO` (`backend/src/services/rentLedger.service.ts:292-381`).

### 2.2 Payments and attempts

`RentPayment` records an attempt against one charge (`backend/prisma/schema.prisma:1188-1215`). Methods are `CARD`, `BANK_TRANSFER`, `CASH`, `CHECK`, and `OTHER`. Statuses are `PENDING`, `SUCCEEDED`, and `FAILED`. A successful payment links to an existing `Transaction` row through `transactionId`, and Stripe identifiers are stored in `stripeCheckoutSessionId` and `stripePaymentIntentId`, both unique.

`appliedAmount` records how much of the attempt actually settled the charge. A manual payment sets `appliedAmount = amount`. A webhook can reconcile a row that a manual payment or waiver already superseded; it then applies at most the charge's remaining outstanding balance, and the unapplied remainder is cash received but not credited to the charge. The invariant is `0 <= appliedAmount <= amount`. When the remainder is positive, the payment's `note` records `Overpayment of $X.XX was received but not applied to this charge.`

A migration-only partial unique index enforces at most one `PENDING` payment per charge:

```sql
CREATE UNIQUE INDEX "RentPayment_one_pending_per_charge"
  ON "RentPayment"("chargeId") WHERE "status" = 'PENDING';
```

See `backend/prisma/migrations/20261205171000_add_rent_ledger/migration.sql:98`. Prisma cannot express a partial index in `schema.prisma`, so this constraint exists only in the migration. A database rebuilt with `db push` instead of migrations will not have it.

### 2.3 Outstanding balance and status

`outstandingFor` returns zero for `WAIVED` and `VOID`; otherwise it returns `max(0, round(amountDue - amountPaid))` (`backend/src/services/rentLedger.service.ts:99-108`). Money is rounded to cents with `Math.round((value + Number.EPSILON) * 100) / 100`; the comparison tolerance is `MONEY_EPSILON = 0.005` (`backend/src/services/rentLedger.service.ts:26-27,67-70`).

`nextChargeStatus` applies these rules in order (`backend/src/services/rentLedger.service.ts:110-120`):

| Condition | Resulting status |
| --- | --- |
| Current status is `WAIVED` | Stays `WAIVED` |
| Current status is `VOID` | Stays `VOID` |
| `amountPaid + 0.005 >= amountDue` | `PAID` |
| `amountPaid > 0.005` | `PARTIAL` |
| Otherwise | `OPEN` |

`status` is stored, but it is derived from the amounts on every successful payment. Outstanding is always derived. A charge can be marked `PAID` with a zero or negative true balance; the display clamps at zero. Nothing in the current code writes `VOID`, and nothing reverses a `WAIVED` or `PAID` charge.

No path applies more than the outstanding balance. A Stripe session created before a manual payment can complete afterwards; the webhook records the full cash receipt but caps `appliedAmount` at what was still owed, so `amountPaid` cannot exceed `amountDue`. See section 5.5.

## 3. API reference

All `/api/rent` routes require a JWT because `app.ts:146` installs `requireAuth` for `/api`, with an explicit public allowlist. The webhook is the only anonymous endpoint here.

Success responses are `{ "success": true, "data": ... }` except the CSV export, which returns raw `text/csv`, and the webhook, which returns an empty 200. Errors are:

```json
{
  "success": false,
  "error": { "code": "MACHINE_CODE", "message": "Human-readable text", "...": "optional details" }
}
```

`OVERPAYMENT` adds `outstanding` and `amount` inside `error` (`backend/src/controllers/rent.controller.ts:17-33`). Authentication failures raised by the global `/api` guard are the exception: they return 401 with a plain `{ "message": ... }` body, not this envelope.

### 3.1 Route summary

| Method | Path | Who | Success |
| --- | --- | --- | --- |
| GET | `/api/rent/ledger` | Operator | 200, `{charges, totals, filters}` |
| GET | `/api/rent/my` | Any authenticated caller; results scoped to `tenantId = userId` | 200, `{charges, totals}` |
| POST | `/api/rent/charges/generate` | Operator | 200, `{period, created, skipped, charges}` |
| POST | `/api/rent/charges/:id/payments` | Operator with access to the charge's rental | 201, `{charge, payment, transactionId}` |
| POST | `/api/rent/charges/:id/checkout` | The charge's tenant, or an operator with access | 201, `{url, sessionId, paymentId, amount, expiresAt}` |
| POST | `/api/rent/charges/:id/waive` | Operator with access | 200, serialized charge |
| GET | `/api/rent/ledger.csv` | Operator | 200, `text/csv; charset=utf-8` |
| POST | `/api/payments/webhooks` | Stripe signature only | 200 empty |

Routes are declared in `backend/src/routes/rent.routes.ts:8-14`. The CSV route is declared first as a defensive ordering; Express matches these paths exactly, so the order is not what separates them.

### 3.2 GET /api/rent/ledger

Operator only. Query parameters:

| Parameter | Behavior |
| --- | --- |
| `rentalId` | Optional. If present, the rental must exist and be in scope; otherwise 404/403. If absent, `rentalScopeFilter` is applied. |
| `from`, `to` | Optional `YYYY-MM-DD` dates, interpreted as UTC. They filter `dueDate` inclusively; `to` is expanded to 23:59:59.999. |
| `status` | Optional enum; anything else is 400 `INVALID_STATUS`. |
| `limit` | Optional; clamped to 1..500, default 200. |

Results are ordered by `dueDate desc, createdAt desc` and include tenant name/email, rental title and unit, all charge fields, outstanding, and the latest payment attempt's `paidAt` and `method` (`backend/src/services/rentLedger.service.ts:257-280`). `totals` sums `amountDue`, `amountPaid`, `outstanding`, and `count` over the returned page only; it is not a portfolio total when `limit` truncates the result. `filters` echoes the normalized rental, dates, status, and limit.

Errors: 400 `INVALID_DATE`, 400 `INVALID_STATUS`, 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, 404 `RENTAL_NOT_FOUND`.

### 3.3 GET /api/rent/my

No operator check. If there is no authenticated user, 401 `UNAUTHENTICATED`. Otherwise it queries `RentCharge.tenantId = userId`, ordered by `dueDate desc, createdAt desc`, with a hard limit of 200 and no filter parameters (`backend/src/controllers/rent.controller.ts:106-117`, `backend/src/services/rentLedger.service.ts:281-291`). An operator who is not also a tenant sees an empty list.

Because the cap is fixed, a tenant with more than 200 charges loses the oldest rows from this view. There is no pagination cursor.

### 3.4 POST /api/rent/charges/generate

Operator only. Body:

```json
{ "period": "2026-12", "rentalId": "optional-rental-id" }
```

`period` defaults to the current UTC month. A malformed value, or a month outside 01..12, is 400 `INVALID_PERIOD`. `rentalId` is optional; when present it must be accessible, otherwise 404 `RENTAL_NOT_FOUND` or 403 `FORBIDDEN`. With no `rentalId`, the caller's rental scope is applied and a pseudo-portfolio audit is written.

Returns `created`, `skipped` (leases considered minus rows created), and the month's serialized charges. Re-running the same month returns `created: 0` and does not change amounts.

### 3.5 POST /api/rent/charges/:id/payments

Operator only; the charge's rental must be in scope. Body:

```json
{ "amount": 500, "method": "CASH", "note": "optional, max 500 characters" }
```

`amount` is coerced with `Number()`. A non-finite or non-positive value is 400 `INVALID_AMOUNT`. `method` is required by the controller (400 `INVALID_METHOD`, "method is required.") and must be a `RentPaymentMethod` (400 `INVALID_METHOD`, "method is not a supported payment method."). `note` is trimmed and truncated to 500 characters.

The service locks the charge row `FOR UPDATE`, rejects `WAIVED`/`VOID` with 409 `CHARGE_NOT_PAYABLE`, rejects an outstanding balance of zero or less with 409 `CHARGE_ALREADY_PAID`, and rejects `amount > outstanding + 0.005` with 400 `OVERPAYMENT` (details: `outstanding`, `amount`). It then creates a `SUCCEEDED` payment with `appliedAmount = amount`, a `RENT_PAYMENT`/`COMPLETED` `Transaction`, updates the charge, links the transaction, and marks every other `PENDING` payment on the charge `FAILED`. After the transaction commits it asks Stripe to expire those superseded sessions; that call is best-effort and cannot fail the payment (`backend/src/services/rentLedger.service.ts:382-512`). Returns 201.

Errors: 400 `INVALID_AMOUNT`, 400 `INVALID_METHOD`, 400 `OVERPAYMENT`, 401, 403 `FORBIDDEN`, 404 `CHARGE_NOT_FOUND`, 409 `CHARGE_NOT_PAYABLE`, 409 `CHARGE_ALREADY_PAID`.

### 3.6 POST /api/rent/charges/:id/checkout

Unlike the operator routes, this one also admits the charge's tenant. The controller loads the charge and permits either the charge's `tenantId` or an operator whose rental scope includes the charge's rental; everyone else gets 403 `FORBIDDEN` (`backend/src/controllers/rent.controller.ts:160-178`).

The controller loads and authorizes the charge first. After that, the service checks configuration before doing its own lookup, so for an existing, accessible charge a deployment without Stripe returns 503 `PAYMENTS_NOT_CONFIGURED` before any payment work. Missing or out-of-scope charges still fail at the controller with 404 or 403. With Stripe configured:

- missing charge: 404 `CHARGE_NOT_FOUND`;
- `PAID`, `WAIVED`, `VOID`, or non-positive outstanding: 409 `CHARGE_NOT_PAYABLE`;
- outstanding below 50 cents: 400 `AMOUNT_TOO_SMALL`;
- an existing `PENDING` payment with a URL whose `checkoutExpiresAt` is still in the future: returns that session instead of creating a new one;
- a `PENDING` payment with no URL created less than five minutes ago: 409 `CHECKOUT_IN_PROGRESS`, because another request is between reserving the row and storing the provider session;
- a stale `PENDING` payment (no URL for over five minutes, or an expired URL): marks it `FAILED`, expires its provider session, then inserts a new `PENDING` card payment and creates the Stripe session.

If two inserts land at the same instant, the partial unique index rejects the loser with Prisma `P2002`, translated to 409 `CHECKOUT_IN_PROGRESS`. The session request carries `idempotencyKey = rent-checkout-<paymentId>`, so a transport retry cannot mint a second session for the same local attempt. Any Stripe failure, including a session with no URL, expires the session if one was created, marks the new payment `FAILED`, and returns 502 `PAYMENT_PROVIDER_UNAVAILABLE` (`backend/src/services/rentLedger.service.ts:562-706`). Returns 201.

The `actorId` argument is accepted but never used by the service.

### 3.7 POST /api/rent/charges/:id/waive

Operator only; charge must be in scope. Body `{ "reason": "..." }`. The reason is trimmed. Empty is 400 `REASON_REQUIRED`; longer than 500 characters is 400 `REASON_TOO_LONG`. Only `OPEN` or `PARTIAL` charges are waivable; anything else is 409 `CHARGE_NOT_WAIVABLE`. The service locks the charge, sets `WAIVED` and `waivedReason`, marks `PENDING` payments `FAILED`, and after commit asks Stripe to expire those sessions (`backend/src/services/rentLedger.service.ts:514-560`). Returns the serialized charge with 200.

`amountPaid` is preserved. A partially paid charge that is waived keeps its payment history, and outstanding becomes zero. There is no un-waive, refund, or `VOID` operation.

### 3.8 GET /api/rent/ledger.csv

Operator only. Accepts the same `rentalId`, `from`, `to`, `status`, and `limit` filters as `GET /ledger`, although export ignores `limit` and applies its own 10,000-row ceiling. Returns `text/csv; charset=utf-8` with `Content-Disposition: attachment; filename="rent-ledger-YYYY-MM-DD.csv"` (UTC date). Columns are in section 7.

### 3.9 Error codes

| HTTP | Code | Where it comes from |
| --- | --- | --- |
| 400 | `INVALID_PERIOD` | Period shape or month outside 01..12. |
| 400 | `INVALID_DATE` | Date not `YYYY-MM-DD` or not a real calendar date. |
| 400 | `INVALID_STATUS` | Status not a `RentChargeStatus`. |
| 400 | `INVALID_AMOUNT` | Manual payment amount non-finite or <= 0. |
| 400 | `INVALID_METHOD` | Missing or unsupported payment method. |
| 400 | `OVERPAYMENT` | Manual payment exceeds outstanding by more than 0.005. |
| 400 | `REASON_REQUIRED` | Empty waiver reason. |
| 400 | `REASON_TOO_LONG` | Waiver reason over 500 characters. |
| 400 | `AMOUNT_TOO_SMALL` | Checkout outstanding below 50 cents. |
| 401 | `UNAUTHENTICATED` | Defensive branch on `/my`; the global `/api` guard normally rejects first with a plain `{message}` body. |
| 403 | `FORBIDDEN` | Role or rental/charge scope failure. |
| 404 | `RENTAL_NOT_FOUND` | `rentalId` does not exist. |
| 404 | `CHARGE_NOT_FOUND` | Charge does not exist. |
| 409 | `CHARGE_NOT_PAYABLE` | Charge is paid, waived, void, or has no balance. |
| 409 | `CHARGE_ALREADY_PAID` | Manual payment against zero outstanding. |
| 409 | `CHARGE_NOT_WAIVABLE` | Charge is not open or partial. |
| 409 | `CHECKOUT_IN_PROGRESS` | An in-flight attempt is still reserving the charge (no URL yet, under five minutes old), or the partial unique index rejected a second pending payment. |
| 502 | `PAYMENT_PROVIDER_UNAVAILABLE` | Stripe session creation or response failed. |
| 503 | `PAYMENTS_NOT_CONFIGURED` | `isConfigured()` is false. |
| 500 | `INTERNAL_ERROR` | Unhandled error; message "Rent ledger request failed." |

`PAYMENTS_NOT_CONFIGURED` is decided by `STRIPE_SECRET_KEY` starting with `sk_` or `rk_` (`backend/src/services/payment.service.ts:204-207`). A copied placeholder such as `sk_test_...` passes this check and fails later as 502, not 503.

## 4. Tenancy and authorization

`backend/src/utils/rentalAccess.ts` defines the roles:

- operators: `ADMIN`, `PROPERTY_MANAGER`, `OWNER` (`:35-39`);
- residents: `TENANT`, `USER` (`:42`).

`rentalScopeFilter` (`:93-117`) returns `undefined` for `ADMIN`, meaning unrestricted. Other operators are scoped to rentals where they are `managerId`, `ownerId`, or `createdById`. Residents are scoped to rentals reachable through a `Lease` with their `tenantId` or an `Application` with their `applicantId`. A missing user becomes `{ id: '__no_user__' }`; an unrecognized role becomes `{ id: '__no_access__' }`, so neither matches a real row.

`canAccessRental` (`:127-154`) grants `ADMIN`, checks the same operator ownership columns, and for residents requires the loaded rental to include a matching `Leases` or `Applications` relation.

The rent routes layer additional checks:

- `GET /ledger`, `GET /ledger.csv`, `POST /generate`, `POST /payments`, and `POST /waive` first require an operator role. `POST /payments` and `POST /waive` then load the charge and require access to its rental.
- `GET /my` deliberately bypasses rental scope and filters on `RentCharge.tenantId = userId`. This is the one place a resident reads rent data, and the relation is the denormalized charge field, not `Lease.tenantId`.
- `POST /checkout` checks the charge directly: tenant ownership uses `charge.tenantId === userId`; operator access uses `canAccessRental` on the included `Rental`. A tenant can therefore pay a charge addressed to them without having access to the operator ledger.

Missing resources return 404; existing but out-of-scope resources return 403. Because checkout loads the charge before checking ownership, an authenticated caller can distinguish "charge does not exist" (404) from "exists but not yours" (403), which is the same distinction the rest of the API makes.

## 5. Online payment lifecycle

### 5.1 Creation

Checkout is Stripe-hosted Checkout in `payment` mode, card only, USD, one line item for the outstanding amount in cents. The session carries `client_reference_id = rentChargeId` and metadata `{ rentChargeId, rentPaymentId }` (`backend/src/services/payment.service.ts:217-248`). The Stripe call is idempotent per local payment row through `idempotencyKey = rent-checkout-<paymentId>`. No card data reaches this application.

The redirect URLs are:

```text
${DASHBOARD_URL}/rent-collection?rent=success&session_id={CHECKOUT_SESSION_ID}
${DASHBOARD_URL}/rent-collection?rent=cancelled
```

`DASHBOARD_URL` defaults to `http://localhost:3002` and a trailing slash is stripped (`backend/src/services/rentLedger.service.ts:657-659`). It is documented in `backend/.env.example`, but a deployment that leaves it unset still sends tenants to localhost after payment.

### 5.2 Expiry

Stripe requires `expires_at` to be at least 30 minutes in the future. The code uses 31 minutes for both the Stripe request and the local `checkoutExpiresAt` (`backend/src/services/rentLedger.service.ts:643-667`). This is one minute longer than the 30-minute figure in the brief; the extra minute provides latency headroom above Stripe's minimum.

An expired session is normally reported by Stripe as `checkout.session.expired`. The ledger also asks Stripe to expire a session when a manual payment, waiver, stale attempt, or failed save supersedes it. There is still no scheduled expiry job: if the event and the best-effort expiry both fail, the local row stays `PENDING` until the next checkout attempt marks it `FAILED`, or until another webhook arrives.

### 5.3 The one-pending rule, and its limit

The partial unique index permits exactly one `PENDING` row per charge. `createCheckout` reuses a live pending session with a URL and a future expiry rather than creating a second one. If two requests try to insert a pending row at the same instant, one insert succeeds and the other raises `P2002`, returned as 409 `CHECKOUT_IN_PROGRESS`. There is no advisory lock.

The index protects simultaneous inserts, and the reservation row protects a request that is still waiting on Stripe. If request A inserts a row and has not stored a provider URL yet, request B sees a `PENDING` row with no URL and refuses with 409 `CHECKOUT_IN_PROGRESS` while that row is under five minutes old. A row older than five minutes is treated as a crashed attempt and may be superseded. The Stripe SDK times out well inside that window, so a normal double-click or slow retry produces one session, not two.

This is a reservation protocol, not a database lock held across the provider call. A pathological provider request that remains open past the five-minute window can still race with a second request. The `appliedAmount` cap ensures the ledger never applies both payments, but the tenant could still be charged twice and need a refund.

### 5.4 503 and 502

- 503 `PAYMENTS_NOT_CONFIGURED` means the deployment has no usable Stripe secret. The service checks it before its own charge lookup, creates no rows, and tells the tenant to arrange another payment method.
- 502 `PAYMENT_PROVIDER_UNAVAILABLE` means Stripe was called and failed, returned no URL, or the local update failed. If a session was created it is expired, then the newly inserted payment row is marked `FAILED`. The error is intentionally generic.

### 5.5 Webhook and reconciliation

The route is `POST /api/payments/webhooks`, anonymous by JWT but authenticated by the Stripe signature over the raw request body. The raw body is captured by the JSON verifier in `backend/src/app.ts:92-99`; the handler passes that buffer to `stripe.webhooks.constructEvent` with `STRIPE_WEBHOOK_SECRET`.

| Stripe event | Action |
| --- | --- |
| `checkout.session.completed` | Reconcile only if `payment_status` is `paid` or `no_payment_required`; otherwise 200 no-op. |
| `checkout.session.async_payment_succeeded` | Same reconciliation. |
| `checkout.session.expired` | Mark the matching `PENDING` payment `FAILED`; return count. |
| `checkout.session.async_payment_failed` | Same as expired. |
| Anything else | 200 no-op. |

Missing raw body or signature returns 400 "Missing Stripe signature or raw request body." A failed signature check returns 400 "Invalid Stripe signature." A reconciliation error returns 500 "Webhook reconciliation failed." so Stripe retries. Other events return an empty 200 (`backend/src/controllers/paymentController.ts:48-88`).

Reconciliation is idempotent at the payment level, not at the event level. `applySuccessfulPayment` locks the charge row `FOR UPDATE`, re-reads the payment, returns `alreadyApplied` if it is already `SUCCEEDED`, and otherwise claims it with an `updateMany` whose condition is `status != SUCCEEDED`. Only the winner adds the amount, recomputes the charge status, creates the `Transaction`, and links it. A replayed event therefore does not add money twice (`backend/src/services/rentLedger.service.ts:737-849`). There is no table of processed Stripe event IDs; the payment status is the deduplication key.

The claim condition is `!= SUCCEEDED`, not `= PENDING`. A `FAILED` payment can therefore become `SUCCEEDED`. That matters for the stale-session case:

1. A tenant starts Checkout; a `PENDING` payment with a live Stripe session exists.
2. The operator records a manual payment. That transaction marks all `PENDING` payments `FAILED` and, after commit, asks Stripe to expire their sessions.
3. If the session still completes, the webhook finds the `FAILED` payment, claims it, applies at most the remaining outstanding balance, records the applied portion in `appliedAmount` and the unapplied remainder in the payment's `note`, and writes a `Transaction` for the full cash received.

The ledger cannot apply more than was owed: `amountPaid` stops at `amountDue` and the charge ends `PAID`. It cannot undo the second charge at the provider. The tenant paid twice, the excess is visible on the payment row, and resolving it is a refund or credit decision outside this release. This is a real operational gap even though the ledger is now arithmetically safe.

Two related edge cases:

- If Stripe creates a session but the local save fails, the code marks the payment `FAILED` and returns 502, and the session ID is never stored. A later completed checkout cannot be matched by `stripeCheckoutSessionId`; `reconcileCheckoutCompleted` returns `null` and the webhook returns 200. The tenant may be charged with no ledger entry. Nothing reconciles by `client_reference_id` or metadata.
- `stripePaymentIntentId` is unique. If Stripe reuses or reports an intent already attached to another payment row, the update raises `P2002` inside the transaction, the webhook returns 500, and Stripe retries indefinitely.

## 6. Manual payments, waivers, and audit

Manual payment is for cash, check, bank transfer, or an offline card payment. It never calls Stripe to collect money. It locks the charge, validates against the locked values, writes the payment with `appliedAmount = amount` and a `Transaction` in one database transaction, updates the charge, links the transaction, and marks other `PENDING` attempts `FAILED`. After commit it asks Stripe to expire those superseded sessions (`backend/src/services/rentLedger.service.ts:382-512`). The transaction is dated `paidAt = now`; there is no backdating field. The API returns 201.

Waiving is an operator decision that the charge is no longer owed. It locks the charge, requires `OPEN` or `PARTIAL`, sets `WAIVED`, records the reason, and marks pending checkouts `FAILED` in the same transaction. After commit it asks Stripe to expire those sessions (`backend/src/services/rentLedger.service.ts:514-560`). It does not refund money already collected and does not change `amountPaid`.

Audit entries are written through `writeAudit` with `actionType = 'RENT_LEDGER'` (`backend/src/services/rentLedger.service.ts:208-235`):

| Action | Entity | Details | Severity |
| --- | --- | --- | --- |
| `RENT_CHARGE_GENERATED` | `RentCharge`, entity ID = rental ID or `PORTFOLIO` | period, created, skipped | INFO |
| `RENT_PAYMENT_SUCCEEDED` (manual) | `RentPayment` | chargeId, amount, method, transactionId, recordedBy | INFO |
| `RENT_PAYMENT_SUCCEEDED` (Stripe) | `RentPayment` | chargeId, transactionId, appliedAmount, unappliedAmount, provider: stripe | INFO |
| `RENT_CHARGE_WAIVED` | `RentCharge` | reason, amountDue, amountPaid | WARNING |

Audit limits:

- `writeAudit` catches and logs failures. A ledger write succeeds even if the audit row does not.
- Audit writes happen after the database transaction commits, not inside it.
- `AuditEntry.userId` is set for generation, manual payments, and waivers from the JWT caller (`backend/src/services/rentLedger.service.ts:369,501,554`). Manual payments also duplicate the actor in `details.recordedBy`. Stripe webhook reconciliation has no human actor and leaves `userId` null. The waiver actor is therefore recorded on the audit row, but not in the charge or payment tables.
- Checkout creation, CSV export, ledger reads, and reminder sends are not audited.
- The portfolio generation entry uses a pseudo-entity rather than a real rental row.

## 7. CSV export

The logical header is exactly the following. In the file every row, including this header, is quoted:

```text
chargeId,period,dueDate,rental,unit,tenant,leaseId,amountDue,amountPaid,outstanding,status,paidAt
```

| Column | Source |
| --- | --- |
| `chargeId` | `RentCharge.id` |
| `period` | `periodStart` as `YYYY-MM` |
| `dueDate` | First 10 characters of the ISO due date |
| `rental` | Rental title |
| `unit` | Unit number, or empty |
| `tenant` | `firstName lastName`, trimmed |
| `leaseId` | Lease ID |
| `amountDue`, `amountPaid`, `outstanding` | Two-decimal strings |
| `status` | Charge status |
| `paidAt` | First 10 characters of the latest payment attempt's `paidAt`, or empty |

Rows use the same filters and tenancy predicate as the ledger, ordered `dueDate desc, createdAt desc`, and are capped at 10,000 (`backend/src/services/rentLedger.service.ts:850-878`). The cap is silent: there is no truncation flag, row count, or warning, so an export larger than 10,000 rows is incomplete without saying so. `limit` does not override the cap.

Every cell is stringified, prefixed with an apostrophe when it starts with `=`, `+`, `-`, or `@`, then wrapped in double quotes with internal quotes doubled (`:725-730`). This neutralizes the common spreadsheet formula payloads. It does not neutralize a leading tab or carriage return, and it does not strip other control characters. The file has no UTF-8 BOM.

## 8. Operator page

The dashboard page is `/rent-collection` (`dashboard/src/App.tsx:74,259-263`), linked from the sidebar as "Rent Collection" (`dashboard/src/components/Layout.tsx:77-82`). The page is `dashboard/src/pages/RentCollectionPage.tsx`.

It provides:

- a rental selector, defaulting to the first rental, with an "All rentals" option;
- a billing-month input, defaulting to the current local month;
- Generate charges, Download CSV, and Refresh;
- four totals cards: charges, amount due, amount paid, outstanding;
- a table with period, tenant and rental, unit, due date, amount due, paid, outstanding, status, and actions;
- per-row Record payment, Payment link, and Waive actions, enabled only for payable/waivable charges;
- a record-payment dialog with amount (default: full outstanding), method (cash by default, then check, bank transfer, card, other), optional note up to 500 characters, and client-side overpayment validation;
- a waiver dialog requiring a reason up to 500 characters; and
- a CSV download for the selected month and rental.

On return from Stripe, the page reads `?rent=success` or `?rent=cancelled`, shows "Payment completed. The ledger is refreshing; the payment appears once the payment provider confirms it." or "Payment was cancelled. No charge was recorded.", strips the query string with `history.replaceState`, and refetches (`:140-172`). The success message is intentionally not a receipt; the webhook may not have arrived yet.

Limits visible in the UI:

- The Generate button is disabled whenever the rental selector is empty (`:569`), even though the API supports portfolio-wide generation and the caption mentions leaving the selector on "All rentals". Portfolio generation cannot be triggered from this page.
- The ledger request is limited to the selected month and the API default of 200 rows; there is no pagination or load-more.
- There is no charge detail view, payment attempt history, refund, reversal, or void action.
- The legacy `/payments` page remains in the dashboard and is a separate transaction list, not this ledger.

## 9. Tenant app

The tenant Payments screen is registered as `Payments` in `propertyapp/src/navigation/RootNavigator.tsx:26,122-123`, and the tenant dashboard's "Pay Rent Now" button navigates to it (`propertyapp/src/screens/TenantDashboardScreen.tsx:196-197,323`).

The screen (`propertyapp/src/screens/RentPaymentScreen.tsx`) loads `GET /api/rent/my` on mount and silently reloads when the app returns to the foreground; it also supports pull-to-refresh. It shows a total outstanding card, charged/paid/charge counts, and a per-charge list with period, property and unit, status label, due date, amount, paid, and outstanding. "Pay online" appears only when outstanding is positive and the status is not `PAID`, `WAIVED`, or `VOID` (`:85-92`). It calls `POST /api/rent/charges/:id/checkout` and opens the returned URL with `Linking.openURL` (`:176-196`).

A 503 is presented as: "Online rent payment isn't set up for this property yet. Please contact your property manager to arrange another way to pay." Other errors are generic retry states. The app has no Stripe SDK and no card form.

Known tenant-side mismatch: the tenant dashboard still renders hardcoded mock rent data, including `currentRent: 1500` and `outstandingBalance: 1500` (`propertyapp/src/screens/TenantDashboardScreen.tsx:107-119,305-307`). That card can disagree with the real ledger on the Payments screen. The Payments screen itself is ledger-backed.

There is no deep link from Stripe back into the app. Both redirect URLs point at `DASHBOARD_URL/rent-collection`, so a tenant who pays from the mobile app finishes in a browser on the operator page (or on `localhost:3002` when `DASHBOARD_URL` is unset), not back in the app. The app refreshes only when it next returns to the foreground. There is no in-app receipt.

## 10. Reminder job

The job is now ledger-driven (`backend/src/services/rentCollection.service.ts`), initialized at boot from `backend/src/index.ts:9,44`, and scheduled with `node-schedule` as `0 0 * * *` (midnight in the server's local time zone).

Each run:

1. Sets a horizon of `now + 3 days` and a cooldown of `now - 72 hours`.
2. Selects `RentCharge` rows with status `OPEN` or `PARTIAL`, `dueDate <= horizon`, and either `lastReminderAt IS NULL` or `lastReminderAt < cooldown`.
3. Includes tenant email and first name, and rental title and unit; orders by `dueDate asc`; takes at most 500.
4. Skips any row whose recomputed outstanding is zero or less.
5. Sends one email and stamps `lastReminderAt = new Date()`.
6. On send failure, logs the error and leaves the stamp untouched so the next daily run retries.

The subject is "Rent payment overdue" when `diffDays < 0`, "Rent payment due soon" when `diffDays <= 3`, and "Upcoming rent payment reminder" otherwise. The body states the outstanding amount to two decimals, the property and unit, and whether the payment "was due N days ago", "is due today", or "is due in N days". It ends with "You can view the charge and pay online from the tenant app." There is no payment link in the email.

There is no lower bound on `dueDate`, so any unpaid charge, however old, re-enters every 72 hours as an overdue reminder. The 500-row cap is per run, ordered oldest due first; a backlog above 500 is processed over subsequent days. There is no leader election, so multiple backend instances would each run the job. There is no per-tenant opt-out, no SMS or push, no in-app notification, no delivery record beyond `lastReminderAt`, and no audit entry. A failed send is retried, but successful sends are throttled only by the charge stamp.

## 11. What this is not

These are explicit non-goals for this release:

1. **No trust accounting.** There is no segregated client-funds ledger, no escrow reconciliation, no three-way bank reconciliation, and no jurisdiction-specific trust report. `RentCharge` is an accounts-receivable record, not a trust account.
2. **No live QuickBooks or Xero sync.** The old accounting stub was deleted in commit `6bd66e54`; it had no callers. The dashboard still offers a "quickbooks" option in `dashboard/src/components/ConnectorManager.tsx:98`, but it is a UI option with no rent-ledger integration. The CSV is the accounting handoff.
3. **No autopay or recurring card charges.** Every checkout is initiated by a tenant or an operator-created payment link.
4. **No ACH for rent.** Checkout is card-only. `backend/src/services/payment.service.ts` contains an unrelated ACH convenience-fee helper (`TENANT_FEE_RATE`), but the rent flow does not use it.
5. **No late fees, interest, or grace-period automation.** `dueDate` is stored; nothing accrues a fee.
6. **No statements, receipts, or PDFs.** A successful payment writes a `Transaction`, not a tenant-facing receipt. The success banner is not a receipt.
7. **No refunds, reversals, chargebacks, or payment deletion.** `createRefund` exists on the generic payment service but no rent route calls it.
8. **No charge editing, deletion, or voiding.** `VOID` is in the enum and handled by the status rules, but no code path sets it.
9. **No partial waiver, settlement plan, or payment plan.** A waiver waives the whole remaining charge.
10. **No multi-currency or tax.** Amounts are USD; there is no tax calculation.
11. **No tenant-reported offline payments.** Only an operator can record a manual payment.
12. **No bank feed or reconciliation import.**
13. **No credit reporting or tenant screening outcome.**
14. **Reminders are email-only and ledger-driven.** There is no per-tenant opt-out, no SMS/push, and no in-app reminder.

## 12. Known gaps and mismatches

### 12.1 Implementation versus the brief

1. **ADR number.** The rent-collection decision is `docs/adr/0009-rent-collection.md`; `0008` was already `docs/adr/0008-maintenance-triage.md`.
2. **Checkout expiry is 31 minutes, not 30.** Stripe requires at least 30; the code adds one minute of latency headroom (`backend/src/services/rentLedger.service.ts:643-667`).
3. **Portfolio generation is API-only.** The operator page disables Generate when "All rentals" is selected, despite the caption and API support.
4. **Tenant dashboard is still mock.** The Payments screen is live, but the dashboard card is hardcoded at 1500.
5. **`DASHBOARD_URL` still falls back to localhost.** It is now documented in `.env.example`, but an unset value silently uses `http://localhost:3002`, which is wrong in production.

### 12.2 Correctness and money-handling limits

6. **A stale checkout can still charge the tenant twice.** Manual payment marks the local row `FAILED` and asks Stripe to expire the session, but if the tenant completes it first the provider collects the money. The ledger applies only the outstanding balance and records the excess on the payment, but there is no automatic refund (section 5.5).
7. **Orphan Stripe sessions are not reconciled.** If session creation succeeds but the local save fails, the 502 path leaves no session ID to match; the webhook ignores the event with 200.
8. **Idempotency is by payment status, not Stripe event ID.** Replays are safe while the payment is `SUCCEEDED`, but there is no event ledger for auditing or for events that arrive out of order.
9. **No expiry job.** Missed `checkout.session.expired` events leave `PENDING` rows until a later checkout or webhook changes them.
10. **`stripePaymentIntentId` uniqueness can wedge a webhook.** A duplicate intent raises `P2002`, returns 500, and Stripe retries.
11. **Excess cash has no home of its own.** `amountPaid` can no longer exceed `amountDue`; the unapplied remainder is implied by `RentPayment.amount - appliedAmount` and stated in the payment's `note` rather than held in a credit-balance account.
12. **Audit is best-effort and partly actorless.** Audit failures are swallowed and writes happen outside the transaction. Generation, manual payments, and waivers record `AuditEntry.userId`, but Stripe-origin payment rows have no actor.
13. **`VOID` is unreachable.** Existing `VOID` rows would be handled, but no endpoint creates one.
14. **Manual payment is not idempotent at the HTTP layer.** A retried request with the same body creates another payment if balance remains; there is no idempotency key.
15. **No receipt or notification on payment.** The tenant sees the ledger on next refresh; no email is sent.
16. **Checkout creation is a reservation protocol, not a lock held across the provider call.** A request that has not stored a session URL reserves the charge for five minutes and concurrent callers get 409. A provider call that somehow remains open past that window can still be superseded (section 5.3).

### 12.3 Data and API limits

17. **CSV truncates silently at 10,000 rows.** No marker or count is returned.
18. **CSV formula guard is partial.** It covers leading `=`, `+`, `-`, and `@`; it does not cover tab, carriage return, or other control prefixes.
19. **No pagination.** Operator ledger caps at 500 and defaults to 200; `/my` is fixed at 200. Totals cover only the returned page.
20. **The partial unique index is migration-only.** It is not represented in `schema.prisma`, so a schema-push workflow loses it.
21. **Two payment routers exist.** `backend/src/routes/payment.routes.ts` is mounted first but has no webhook route; the webhook comes from `backend/src/routes/paymentRoutes.ts:63` via the route barrel. This works through Express fall-through but is easy to break.
22. **A placeholder Stripe key passes configuration.** `sk_test_...` starts with `sk_`, so the deployment reports configured and fails as 502 instead of 503.

### 12.4 Test coverage gaps

23. The backend tests cover the in-flight 409 reservation, the stale `FAILED -> SUCCEEDED` reconciliation, the applied-amount cap, provider-session expiry, and the idempotency key. They do not cover 502 provider failure, `AMOUNT_TOO_SMALL`, the `P2002` insert race, or `checkout.session.expired`/`async_payment_failed` webhooks. They assert the audit actor for generation, a manual payment, and a waiver, but do not cover the remaining audit paths.
24. There is no test for multi-instance reminder duplication or for the 500-row cap.

## 13. Security and counsel questions

**Security**

1. Is Stripe Checkout acceptable as the only card surface (no PAN/CVV in this application), and does the deployment meet the resulting SAQ A scope?
2. How is `STRIPE_WEBHOOK_SECRET` rotated, and is the webhook endpoint rate-limited or otherwise protected beyond signature verification?
3. Should webhook events be recorded by Stripe event ID so out-of-order and duplicate deliveries are auditable, not only idempotent by payment status?
4. Should operators be allowed to both record manual payments and waive charges, or does that require separation of duties? `AuditEntry.userId` is set for operator actions but null for Stripe-origin payments.
5. Who is allowed to export the ledger CSV, and where do downloaded files go? The CSV contains tenant names, units, and balances; it does not contain emails.
6. What is the retention period for `RentCharge`, `RentPayment`, `Transaction`, and `AuditEntry` rows, and does it match the jurisdiction?
7. Should error messages distinguish "charge not found" from "not yours" (404 vs 403)? The current API does.

**Counsel and operations**

8. Does recording rent in a software ledger create trust-accounting obligations in the jurisdictions served? This release explicitly does not segregate funds.
9. What notice, grace period, and late-fee rules apply before a charge can be treated as delinquent? None are implemented; the reminder email is the only collection action.
10. Can a property manager waive rent unilaterally? What documentation, approval, or tenant notice is required? The waiver is a single operator action with a free-text reason.
11. What happens to a partial payment when a charge is waived, and is any refund required? The code keeps the payment and does not refund.
12. How should a stale Stripe checkout that completes after a manual payment be resolved? The code records the full cash receipt but applies only the outstanding balance, and does not refund automatically.
13. Are tenant-facing receipts or annual statements required? The code produces neither.
14. What are the requirements for retaining payment-method metadata and Stripe identifiers, and for deleting tenant data on request?
15. Does the CSV formula-injection mitigation meet the finance team's spreadsheet standards, or is a safer export format required?
16. Is USD-only acceptable for all properties, or is multi-currency required before rollout?

## 14. Tests

| Suite | Tests | Coverage |
| --- | --- | --- |
| `backend/src/__tests__/rent-collection.test.ts` | 16 | generation and idempotency; invalid period and date; mid-month proration; ledger totals and foreign-rental 403; `/my` scoping; manual partial payment and `Transaction`; overpayment and role failures; unconfigured 503; checkout create/reuse and idempotency key; in-flight reservation 409; paid webhook applied once; stale `FAILED -> SUCCEEDED` capped at outstanding with overpayment note and provider expiry; invalid signature; paid charge 409; waiver and second waiver 409; CSV formula neutralization and tenant 403. |
| `backend/src/__tests__/rent-reminders.test.ts` | 1 | due-soon and overdue selection, outstanding amount in the email, 72-hour cooldown and `lastReminderAt`. |
| `dashboard/src/services/rentService.test.ts` | 16 | ledger envelopes and filters, generation, manual payment, checkout, waiver, CSV blob, error mapping, month range and leap year. |
| `propertyapp/src/services/__tests__/rentService.test.ts` | 9 | envelope and bare payload normalization, checkout, 503 classification, transient errors, missing URL. |

Covered audit assertions: `RENT_CHARGE_GENERATED`, `RENT_PAYMENT_SUCCEEDED`, and `RENT_CHARGE_WAIVED` each persist the operator's `userId`. Not covered: 502, `AMOUNT_TOO_SMALL`, the `P2002` insert race, provider expiry-event webhooks, the remaining audit paths, multi-instance reminders, and the 10,000-row CSV ceiling.