# Dashboard ↔ backend API contract

The React dashboard (`dashboard/`) is the only consumer of these endpoints, so
their payloads are a contract, not an implementation detail. This page records
what the backend guarantees, what it deliberately does not, and which dashboard
screens still call endpoints that do not exist.

Verified end to end on 2026-12-02 against a running stack (`npm run dev`):
every screen below loads with **0 failed API calls and 0 page errors**.

## Auth model

- `app.use('/api', requireAuth)` authenticates every API call but performs **no**
  authorization. Read-only list routes therefore rely on authentication plus the
  controller-level role checks noted below.
- `GET /api/tenants` is **operator-only** (`isOperator` → PROPERTY_MANAGER /
  OWNER / ADMIN); residents get `403 {"error":"Only property managers may list tenants"}`.
  Payment writes (`POST/PUT/DELETE /api/payments`) are operator-only too.

## Endpoints

### `GET /api/tenants?page&limit&search`

Wrapped page: `{ data: Tenant[], total }`. `limit` defaults to 10, clamps 1..100;
`search` matches first name, last name or email (case-insensitive); order is
last name then first name.

```
Tenant = {
  id, name, email, phone: string | null,
  status: 'active' | 'pending',      // 'pending' = no ACTIVE lease
  leaseId: string | null,
  leaseStart: 'YYYY-MM-DD' | null,   // date-only on purpose (see Dates)
  leaseEnd:   'YYYY-MM-DD' | null,
  unitId: string | null,             // lease.rentalId
  createdAt, updatedAt
}
```

The projection is an allow-list (`TENANT_SELECT`). The `User` row also holds
`password`, `mfaSecret`, `refreshToken` and `passwordResetToken`; before this
projection existed, `GET /api/tenants` returned the raw row — including bcrypt
hashes — to any authenticated caller. Never widen this select without deciding
that the new column is safe to publish.

### `GET /api/leases`

**Bare array**, no envelope: `Lease[]`. The mobile app type-guards on
`Array.isArray` and derives occupancy from `rentalId`/`status`; wrapping this in
`{ data, total }` would silently empty its insights. Pagination is therefore not
supported here.

Each row is the stored lease plus:

```
unitId: string            // = rentalId
unitAddress: string       // unitNumber ?? title ?? "address, city, state"
tenantName: string
paymentFrequency: 'monthly'  // Lease has no frequency column; rent is monthly
startDate, endDate: 'YYYY-MM-DD'
```

### `GET /api/units/vacant?limit`

Bare array (the dashboard renders a card list): `{ id, propertyId, unitNumber,
address, city, state, size, bedrooms, bathrooms, rent, availableDate,
description }`. Rows are `isAvailable = true AND status = 'ACTIVE'`, ordered by
available date ascending, `limit` default 5, clamp 1..50. Registered above
`GET /api/units/:id` so `vacant` is not read as an id.

### `GET /api/payments?page&limit&search&status&method&dateFrom&dateTo`

Wrapped page: `{ data: PaymentRecord[], total }`, newest first.

```
PaymentRecord = {
  id, tenantId, leaseId, amount,
  paymentMethod: 'unknown',        // Transaction stores no method
  paymentDate,                     // = transactionDate
  status: 'pending' | 'completed' | 'failed',
  notes: string | null,            // = description
  createdAt, updatedAt,
  tenantName, leaseDetails
}
```

Unknown `status` or any `method` returns an **empty page** rather than an
unfiltered one: no row can match, and silently ignoring the filter would
misrepresent the result.

### `GET /api/payments/overdue?propertyId&tenantId&dateFrom&dateTo&minDaysOverdue&maxDaysOverdue&limit`

Bare array of `{ id, tenantId, tenantName, unitNumber, propertyId, amount,
dueDate, daysOverdue, paymentMethod: 'unknown' }`. A payment is overdue when
`status = PENDING` and `transactionDate` is before local midnight today;
`daysOverdue = floor((now - transactionDate) / 86400000)`, so it is always ≥ 1.
Day bounds are inclusive and applied in memory.

### `POST /api/payments` · `PUT /api/payments/:id` · `DELETE /api/payments/:id`

Operator-only. Body: `{ leaseId, amount, status?, paymentDate?, notes? }`.
`paymentDate` accepts an ISO timestamp or `YYYY-MM-DD` (local midnight); it is
stored in `transactionDate`, and the transaction type is `RENT_PAYMENT`.
Validation failures are `400` (amount ≤ 0, empty/missing leaseId, unknown
status), unknown ids are `404`. Responses are the same `PaymentRecord` shape as
the list.

### `GET /api/documents?page&limit&search&type&entityId&propertyId&tenantId&leaseId&dateFrom&dateTo`

Wrapped page of `{ id, name, fileUrl, fileType, fileSize, uploadedBy,
propertyId, tenantId, leaseId, maintenanceId, tags: [], sharedWith: [],
version: 1, permissions: 'private', uploadedAt, updatedAt, uploadedByName }`.
`entityId` and `propertyId` both address a rental; contradictory values return an
empty page. `type` is validated case-insensitively against `DocumentType`.

### `GET|POST /api/maintenance-requests/*`

Alias of `/api/maintenance`: the same router is mounted at both prefixes. The
dashboard uses the plural form; existing clients keep the singular one.

## Dates

Lease dates are calendar dates, not instants. The API serialises them as
`YYYY-MM-DD`; the dashboard parses bare dates at **local** midnight. Passing an
ISO timestamp (`2023-06-01T00:00:00.000Z`) makes every browser west of UTC render
the previous day, which is exactly the bug this convention fixes.

Timestamps that are real instants (`createdAt`, `paymentDate`, `uploadedAt`)
remain full ISO strings.

## Known gaps

These dashboard screens/buttons still call backend routes that do not exist
(they were outside the scope of the contract repair):

| Surface | Missing endpoints |
| --- | --- |
| Documents page | `POST /documents/upload`, `PUT` and `DELETE /documents/:id`, `GET /documents/:id/download`, `/documents/:id/{move,tags,share,versions}`, `/documents/bulk/*`, `GET /documents/search` |
| Admin nav | `/users`, `/roles`, `/permissions`, `/user-invitations`, `/reports` are linked in `Layout.tsx` but not registered in `App.tsx`; `role.routes.ts` is mounted at `/api/roles` while defining `/roles` and `/permissions`, producing the accidental paths `/api/roles/roles` and `/api/roles/permissions` |
| Vendors / Analytics / Settings | no route and no nav entry; those URLs correctly render the 404 page |

Everything else the dashboard calls while navigating the main menu is
implemented and covered by Jest suites
(`backend/src/__tests__/dashboard-endpoints.test.ts`,
`dashboard-tenant-lease-shape.test.ts`, `dashboard-payments-crud.test.ts`).
