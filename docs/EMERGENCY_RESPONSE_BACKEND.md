# Emergency Response backend — persistence, tenancy, and client wiring

**Date:** 2026-12-02
**Branch:** `expo58-upgrade` (feature work layered on current HEAD)
**Scope:** backend emergency-response module, Prisma schema + migration, dashboard client adapter

## What changed

The module previously returned hardcoded fixtures and `console.log`ged its writes.
Every handler now reads and writes real rows in PostgreSQL:

| Area | Before | After |
|---|---|---|
| `GET /alerts` | one fabricated fire alarm | tenant-scoped `EmergencyAlert` rows |
| `PATCH /alerts/:id/status` | `501 Not Implemented` | updates row + appends `EmergencyAlertUpdate` |
| contacts (4 handlers) | `501` | CRUD over `EmergencyContact`, scoped by rental |
| protocols (2 handlers) | `501` | reads `EmergencyProtocol` + steps, step completion recorded |
| incidents | `501` | persists `EmergencyIncidentReport` |
| emergency-services (4 handlers) | `501` | persists `EmergencyServicesReport`, updates, communication log |
| chat + voice (3 handlers) | `501` | persists `EmergencyChatMessage` / `EmergencyVoiceNote` |
| notification config (2 handlers) | `501` | per-user upsert/read via `EmergencyNotificationConfig` |

`POST /alerts` was added to the router so alerts can actually be created.

## Domain model

A **Rental** is the tenancy boundary. New models are all scoped to it:
`EmergencyAlert`, `EmergencyAlertUpdate`, `EmergencyContact`,
`EmergencyProtocolStep`, `EmergencyIncidentReport`,
`EmergencyServicesReport`, `EmergencyServicesUpdate`,
`EmergencyServicesCommunication`, `EmergencyChatMessage`,
`EmergencyVoiceNote`, and `EmergencyNotificationConfig`.
Each carries explicit enums for status/priority/type where the domain needs a
closed set. Records linked to users use named Prisma relations (reporter,
assignee, sender) rather than a free-text body field.

## Authorization

Implemented in `backend/src/services/emergencyResponseAuth.ts`:

- **Admin** — read/write any rental's records.
- **Property manager / owner / creator** — read/write only their own rentals.
- **Tenant** — read alerts and posts on a rental they lease; may create incident
  and emergency-services reports and chat messages, attributed to their own
  authenticated identity. Cannot alter alert status, contacts, protocol steps,
  or another user's notification config.
- Every handler derives the rental from the persisted row (`alertRentalId`,
  `contactRentalId`, `servicesReportRentalId`) before authorizing; no handler
  trusts a body-supplied `rentalId` for an existing record.
- Cross-tenant access returns **404** (not 403) so another landlord's rental
  existence is not confirmed.

## Client wiring

`dashboard/src/services/emergencyResponseWire.ts` maps the flat backend rows
(status/priority/type enums, camelCase ids, nested JSON) into the richer
`EmergencyAlert` / `EmergencyContact` view models the UI already consumes.
The service adapter applies it on every alert/contact read and write; no UI
component was rewritten. `filters.propertyId` is forwarded as `rentalId`.

## Migration

`backend/prisma/migrations/20261202110000_add_emergency_response_persistence/`
is idempotent: its SQL guards every enum/table/index/FK with existence checks
so it applies cleanly to a database that already has the objects. Since
`20261202130000_sync_schema_with_migrations` the migration chain is the schema
source of truth — CI runs `prisma migrate deploy` with no `db push` fallback —
so the guards are now belt-and-braces rather than a necessary workaround.
Verified by applying it twice to a fresh database with no errors, and by
`prisma migrate deploy` on a fresh DB.

## Verification evidence

| Gate | Result |
|---|---|
| Persistence suite (`emergencyResponse.persistence.test.ts`) | 20/20 passed (incl. unfiltered-list tenancy regression) |
| Property-scoped authz suite (`property-scoped-authz.test.ts`) | 28/28 passed |
| Full backend Jest | 62 suites, 618 passed / 3 skipped |
| Backend ESLint | 0 errors (154 pre-existing warnings) |
| Monorepo `tsc --noEmit` | 0 errors across all 4 workspaces |
| `prisma migrate deploy` on fresh DB | all 52 migrations applied |
| Dashboard Jest | 91 suites, 1064 passed (incl. 2 adapter tests) |

## Notes / non-goals

- There is still **no live 911/PSAP integration**. `reportToEmergencyServices`
  persists the report and a communication record; it does not claim a call was
  placed. Real dispatch requires an external provider and is out of scope.
- Voice notes are stored as data URLs in the row. Swapping in object storage is
  a deployment decision, not a correctness blocker.
- The existing WebSocket service is untouched; this work covers the REST API.
# Emergency Response security review fixes — 2026-12-02
