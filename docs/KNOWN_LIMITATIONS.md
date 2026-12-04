# Known Limitations — Blocked on Product Decisions

**Last verified:** 2026-12-02
**Status of the build:** all automated gates pass. The two open product
decisions (§1 emergency-response persistence, §2 occupancy/rent "ML") are both
RESOLVED — §1 by implementing the backend, §2 by relabelling the heuristics
honestly. No product decision currently blocks the build. Historical detail is
retained for context so it is not mistaken for current work.

---

## 1. Emergency Response module — RESOLVED 2026-12-02 (backend persistence + tenancy)

> **Status: implemented.** All 21 handlers now read/write real Prisma rows,
> scoped to the Rental tenancy boundary; the 16 previously stubbed handlers are
> live and zero handlers return 501. See `docs/EMERGENCY_RESPONSE_BACKEND.md`
> for the schema, authorization rules, wire adapter, and verification evidence.
> The historical analysis below describes the state before 2026-12-02 and is
> retained only for context.

### Historical: two client models, no backend persistence

**What the UI claimed vs. what existed before 2026-12-02.**
`dashboard/src/components/emergency-response/*` renders an alert dashboard,
contact management, and incident reporting. At that time the backend could only
serve part of that:

| Endpoint | Backend reality |
|---|---|
| `GET /api/emergency-response/alerts` | ✅ Implemented — returns `MaintenanceRequest` rows with `priority: EMERGENCY` |
| `GET /api/emergency-response/alerts/:id` | ✅ Implemented — same shape |
| everything else (16 handlers) | ❌ `501 Not Implemented` at the time — now all implemented and persisted |

The pre-fix controller documented that the previous implementation returned
hardcoded fixtures (a fake fire alarm in "Building A, Floor 3", fake contacts at
`fire@emergency.gov`) and only `console.log`ged its writes. Returning 501 was
the honest answer then: 200 would have claimed a write that never happened.

**The type mismatch is a symptom of that gap, not an independent bug.**
`dashboard/src/types/emergency-response.ts` and
`dashboard/src/services/emergencyResponseService.ts` each declare their own
`EmergencyAlert` / `EmergencyContact`:

| Concept | `types/` model | `services/` model |
|---|---|---|
| contact phone | `phone` | `primaryPhone` |
| contact availability | `availability.hours` | `availability.schedule` |
| contact specialties | `specialties` | `specializations` |
| alert location | nested `location.address`, `propertyId` | `location.building`/`floor`/`room` |
| alert timeline | `updates[]` | `timeline[]`, `responseTeam[]`, `resources[]` |

Neither matches the backend's actual `MaintenanceRequest` row.

**The duplicate-model half of this is now resolved (2026-12-02).** The two
client models were collapsed into one: `emergencyResponseService.ts` now
re-exports `EmergencyAlert` / `EmergencyContact` from
`types/emergency-response.ts` instead of declaring its own. This was safe
because nothing imported the service's duplicate types and no component read any
of their service-only fields (`primaryPhone`, `specializations`,
`availability.schedule`, `affectedAreas`, `responseTeam`, `communicationLog`,
`isActive`, …) — they were speculative scaffolding. The change removed the last
**8 TypeScript errors in the monorepo**; `tsc` is now **0 across all four
workspaces** and the CI baseline is `BASELINE=0`.

**What was resolved:** the backend persistence layer (13 `Emergency*` Prisma
models + idempotent migration) and all 16 previously stubbed handlers are now
implemented and tenant-scoped. The unified client model is validated against the
real Prisma-backed server by `emergencyResponse.persistence.test.ts` (20 tests)
and the dashboard wire adapter tests. No product decision remains for §1.

---

## 2. Occupancy and rent insights — RESOLVED 2026-12-02 (relabelled as rule-based estimates)

> **Status: resolved by option (b), relabelling.** There is still no trained
> occupancy or rent model, and the app no longer claims one. The two heuristic
> methods are now named `estimateOccupancy` / `estimateRent`, every response
> carries `method: 'rule_based'` plus a human-readable `basis` list, and the
> invented `confidence: 0.7` / `0.75` values are gone. The screen that presented
> them no longer renders hardcoded mock rows: it reads real rentals and active
> leases, and says "rule-based estimates computed on this device — no trained
> model is involved".

**What changed (2026-12-02):**

| Before | After |
|---|---|
| `forecastOccupancy` / `optimizeRent`, both unreachable | `estimateOccupancy` / `estimateRent` in `propertyapp/src/services/mlPredictionService.ts`, both called by the screen |
| `confidence: 0.7` / `0.75` hardcoded | no confidence field; `method: 'rule_based'` + `basis: string[]` instead |
| UI titled "ML Insights", subtitle "AI-powered predictions" | "Property Insights", subtitle states which tabs use the backend service and which are device-side estimates |
| Occupancy/rent tabs rendered hardcoded rows ("Sunset Apartments", 0.87 confidence, $1,950) that never called the service | Occupancy = active leases ÷ rentals; rent = per-listing current rent, with the market comparison reported **unavailable** when no market data exists |
| Clamp of `[0.5, 0.99]` (could report impossible occupancy as 99%) | clamped to `[0, 1]`, and a rate outside it is corrected rather than trusted |

Components were renamed to match: `propertyapp/src/components/ml/OccupancyEstimateCard.tsx`
and `RentEstimateCard.tsx` (the old `OccupancyForecastCard` /
`RentOptimizationCard` were deleted). `RentEstimateCard` shows a "Market
comparison unavailable" panel instead of inventing a suggested rent; that path is
the normal case today because `Rental` rows carry no market-rent column. Unit
tests for both heuristics live in
`propertyapp/src/services/__tests__/mlPredictionService.test.ts` and assert
`axios.post` is never called.

**There is still nothing to call.** `backend/src/predictive-analytics/api-simple.py`
exposes `/health`, `/predict/churn`, `/predict/maintenance`, and
`/api/predict/tenant-issue` — no `/forecast/occupancy` or `/optimize/rent`. Its
`/health` response reports `"mode": "rule_based_only"` and `"models_loaded": []`,
and `backend/src/predictive-analytics/models/` contains no trained artifacts.

**Option (a) remains available and is not a blocker.** Training and deploying real
occupancy/rent models, then adding the two Flask routes and switching the client
to HTTP, is a data-science project that can be picked up on its own schedule.
Until then the app labels these as estimates, which is accurate.

---

## 3. Verify-only items (not blockers)

These were checked and are fine, recorded so they are not re-investigated:

- **Backend boot (G7):** `node dist/index.js` starts cleanly against live
  PostgreSQL, MongoDB and Redis — logs `Redis connected successfully`,
  `MongoDB connected successfully`, `Connected to PostgreSQL via Prisma`,
  `Server successfully started on port 3001`. `GET /api/health` → 200,
  `GET /api` → 401 (auth required), `GET /health` → 404 (the API is mounted
  under `/api`).
- **Flask ML API:** `api-simple.py` boots on `:5001` with only
  `flask==3.0.3` + `flask-cors==4.0.0` (the two imports it actually uses). CI now
  installs exactly those and polls `/health` before running Jest.
- **`IncidentType.SUSPICIOUS_ACTIVITY`:** migration added at
  `backend/prisma/migrations/20261201214500_add_suspicious_activity_incident_type/`
  and verified to apply and re-apply cleanly. CI's `prisma migrate deploy` reports
  50 migrations and "All migrations have been successfully applied."

---

## 4. Dependency vulnerabilities — the `npm audit` gate is a hard zero

**Status: blocking ratchet with `BASELINE_CRITICAL=0`.** `npm audit` in
`.github/workflows/ci.yml` used to be `continue-on-error: true`, which meant it
printed findings that could never fail the build. It now **fails on any critical
advisory** — the same ratchet pattern the test and type gates use. The last two
criticals were closed on 2026-12-02 (see "Criticals went 2 → 0" below), so every
critical found from here on is a regression that fails CI.

**What was fixed (2026-12-02):** several rounds of *targeted* upgrades — mostly
in-range, with the semver-majors confined to packages whose call sites were
re-verified — and never a blanket `npm audit fix`.

Round 1 — `mongoose` 8.18.0 → 8.24.12, patching the `__proto__`-prefixed
dotted-path prototype-pollution advisory and the `Schema.prototype.virtual()`
advisory. Mongoose is a **direct, runtime** backend dependency, so this mattered.

Round 2 — five backend runtime dependencies, each a patch/minor bump inside its
existing semver range:

| Package | From | To |
|---|---|---|
| `express` | 4.21.2 | 4.22.3 |
| `axios` | 1.11.0 | 1.21.1 |
| `multer` | 2.0.2 | 2.5.0 |
| `express-validator` | 7.2.1 | 7.3.2 |
| `morgan` | 1.10.1 | 1.12.1 |

Round 3 — npm `overrides` for the transitive criticals that *do* have a patched
release in their existing major line (the repo already used `overrides` for
`ip`, `jsonwebtoken`, `node-forge`, `semver`, `react`, `@mui/utils`):

| Package | Override |
|---|---|
| `cross-spawn` | `^7.1.2` |
| `handlebars` | `^4.7.10` |
| `protobufjs` | `^7.6.6` |
| `shell-quote` | `^1.8.4` |
| `websocket-driver` | `^0.8.3` |
| `fast-xml-parser` | `^5.12.1` |

After all three rounds: **critical 9 → 2, high 91 → 62, total 178 → 140.** Backend
`tsc` 0, build exit 0, backend 598 passed / 3 skipped, dashboard 1062, propertyapp
8, ContractorApp 10 — all four workspaces at their type baselines. (`npm install`
also promoted `lodash` into backend `dependencies` as a phantom entry — nothing in
`backend/src` imports it, so it was removed rather than left to inflate the tree.)

A `tar` override to `^8.0.5` was attempted and **withdrawn**: tar 8 requires
Node ≥22 and npm could not satisfy it against `@expo/cli`'s nested tar 7.x, so it
left the tree with `invalid` entries. A `^6.2.1` override likewise conflicted
with propertyapp's nested 7.4.3. The override was removed rather than shipped
broken; `npm ls tar` is clean with no `invalid` entries.

**What a blanket `npm audit fix` did — and why it was reverted.** Applying it
reduced criticals 8 → 1 and highs 91 → 27, but it rewrote 13k lockfile lines and
**broke the mobile workspaces**: `propertyapp` went 0 → 97 type errors and
`ContractorApp` 0 → 81. It was reverted wholesale (`git checkout
package-lock.json` + reinstall); the targeted mongoose patch was kept. Do not
re-run a blanket `npm audit fix` without re-verifying all four workspaces.

**Round 4 (2026-12-02) — the high-severity pass.** The remaining 45 highs were
remediated with targeted, per-package upgrades rather than a blanket
`npm audit fix`:

| Area | Change |
|---|---|
| OpenTelemetry (backend) | `@opentelemetry/sdk-node` + `exporter-trace-otlp-http` 0.202 → **0.221.0**, `auto-instrumentations-node` 0.60 → **0.79.0** (clears exporter-prometheus and propagator-jaeger transitively; `@opentelemetry/api` stays 1.9) |
| Runtime deps (backend) | `nodemailer` 7 → **10.6.3** (single 3-line `createTransport`/`sendMail` call site), `sharp` 0.34 → **0.35.6**, `ws` → **8.23.1**, `socket.io` → **4.8.4**, `express-rate-limit` → **8.5.1**, `sequelize` → **6.37.8** (migration script only) |
| Dashboard | `react-router-dom` → **7.18.5**, `vite` → **7.3.7**, `jest` 30.0 → **30.5.2**, removed the unused `compression-webpack-plugin` / `customize-cra` / `brotli-webpack-plugin` (the dashboard builds with Vite) |
| Tooling | `@typescript-eslint` 6/7 → **8.74.0** in backend and propertyapp |
| Removed | root `codex` (dead; `marked 0.2.10` went with it), backend `node-apn` (imported nowhere) |
| Overrides | `node-forge` ^1.3.1 → **^1.4.4**, `brace-expansion` ^2.0.1 → **^2.1.8**, added `minimatch@^3.1.2` → **^3.1.5** |
| Engines | root `engines.node` **>=20.9.0** (sharp 0.35's floor) |

Result: **high 45 → 3, total 126 → 54, critical 0** (moderate 76 → 48, low 5 → 3).
All four workspaces re-verified afterwards: backend `tsc` 0 errors and 62 suites /
620 passed / 3 skipped, dashboard 91 suites / 1064 passed, propertyapp 3 suites /
20 passed, ContractorApp 3 suites / 10 passed, all lints 0 errors, dashboard
production build green, plain `npm ci` green (the CI path), and runtime smoke tests
for nodemailer 10, sharp 0.35 and `NodeSDK` 0.221.

**Why the lockfile was updated in place, not regenerated.** Deleting
`package-lock.json` and re-resolving everything scored better on audit (41 total /
2 high) but dragged in unrelated transitive upgrades: `@types/express`
5.0.3 → 5.0.6 pulled `@types/express-serve-static-core` 5.1.3, whose
`req.query` typing change produced **229 new `tsc` errors**, and a second
`google-auth-library` copy (10.5.0 vs 10.9.1) broke `googleCalendar.service.ts`
type identity. Instead the lockfile was rebuilt from the last green lock with
`npm install --package-lock-only` plus targeted `npm update` calls, so untouched
packages keep the versions CI already verified. The `invalid` marker set is a
strict subset of the pre-change baseline (`semver@7.7.2` is gone; nothing new).

**Two deliberate pins, both load-bearing:**

- `natural` is pinned to **8.1.0** (not `^8.1.0`). natural 8.1.1+ depends on
  `afinn-165@2`, which is ESM-only; Jest 29 cannot parse
  `export const afinn165 = {` inside `node_modules`, and 25 backend suites failed
  with `SyntaxError: Unexpected token 'export'`. Node 22's `require(esm)` hides
  this at runtime, so only the tests catch it.
- The runtime bug this pass exposed: `backend/src/services/photoAnalysis.service.ts`
  read `stats.channels[0].standardDeviation`, but sharp's `ChannelStats` field is
  `stdev` — the value was always `undefined`, so `sharpness` was `NaN` and the
  quality score silently degraded. Fixed to `stats.channels[0].stdev` with
  regression tests (a mocked fallback path and a real-sharp contract test).

**Accepted risk instead of forcing a fix (3 highs, all documented):**

- `query-string` / `decode-uri-component` — reached only through
  `@googlemaps/google-maps-services-js`, which pins `query-string <8`. Every
  patched `query-string` is ESM-only and would throw `ERR_REQUIRE_ESM` against
  that CJS client. The only consumer,
  `backend/src/services/geocodingService.ts`, builds URLs from configuration, not
  from user input, so the affected parser path is not attacker-reachable.
- `minimatch` — the vulnerable copies (8.x/9.x/10.2.6) are dev-tooling
  dependencies of Jest 30's `glob` and `@expo/fingerprint`. Forcing
  `minimatch@^9.0.4` to 11 left `invalid` markers inside
  `babel-jest/node_modules/glob`, so the override was withdrawn; glob patterns in
  tests come from source, never from user input.

**What remains.** Measured against `registry.npmjs.org` after Round 4 (the default
mirror `registry.npmmirror.com` does not implement the audit endpoint, so
`npm audit` cannot run locally without `--registry`):

| Severity | Count |
|---|---|
| critical | **0** |
| high | 3 |
| moderate | 48 |
| low | 3 |
| **total** | **54** |

**Criticals went 2 → 0 on 2026-12-02**, all three cleared by in-range changes
rather than by accepting the risk:

- `proxy-addr@2.0.7` → **2.0.8** via a root `overrides` entry. The earlier note
  here said no patched release existed; that stopped being true — jshttp
  published 2.0.8 on 2026-09-15 with the same `forwarded`/`ipaddr.js` deps, and
  express's `~2.0.7` range already accepts it. Verified: `npm ls proxy-addr`
  resolves a single 2.0.8 with no `invalid` entries, and an express app with
  `trust proxy` set correctly resolves `X-Forwarded-For` through the patched
  parser. Note that `npm install` alone did **not** move the already-installed
  copy — `npm update proxy-addr` was required.
- `bcrypt@5.1.1` → **6.0.0** removes `@mapbox/node-pre-gyp` entirely, which was
  the only reason the backend pulled `tar@6.2.1`. bcrypt 6 ships prebuilt
  binaries for every platform this repo builds on (linux-x64/arm64 glibc+musl,
  darwin-x64/arm64, win32-x64/arm64), needs no install-time compile, and its
  API is unchanged for the single `bcrypt.hash` call site in
  `backend/src/controllers/userController.ts`. Verified with a real
  hash/compare round-trip and the full backend suite (62/62 suites, 618 passed).
- `tar <= 8.0.1` — the last holdout, reached only through `ContractorApp`'s
  `expo@52.0.47` → `@expo/cli@0.22.26` → `tar@6.2.1` (and its `cacache` copy).
  tar 8 requires Node ≥22 and `@expo/cli@0.22.x` pins `tar ^6.2.1`, so every
  override shape (`^8.0.5`, `^7.5.24`, nested per-parent) left `invalid`
  entries. **Cleared by migrating ContractorApp from Expo 52 to 58**
  (`docs/EXPO-SDK-58-UPGRADE.md`): Expo 58's `@expo/cli@58.1.23` depends on
  `multitars` instead of `tar`/`cacache`. `npm ls tar --all` now prints nothing
  at all.

**The audit gate is now a hard zero.** `BASELINE_CRITICAL` in
`.github/workflows/ci.yml` is `0`, and the step fails the build on any critical.
Highs are **not** gated, but Round 4 took them 45 → 3; the remainder is the
accepted-risk set listed above. The next step, if anyone wants the last three
gone, is the same discipline as Round 4: one chain at a time, all four
workspaces re-verified after each bump, never a blanket `npm audit fix` (see the
warning above).

**Update (2026-12-02, Expo SDK 58 upgrades):** propertyapp moved from Expo
53 / RN 0.74 to Expo 58 / RN 0.88 / React 19, and ContractorApp moved from
Expo 52 / RN 0.73 / React 18 to the same Expo 58 line. Because both mobile
workspaces now agree, npm hoists a single `react-native@0.88.1` and a single
`expo@58` — the duplicate-native-module warning that dominated the previous
upgrade's notes is now only the React 18/19 split with the dashboard. See
`docs/EXPO-SDK-58-UPGRADE.md` for the details.


For context, the previously-alarming transitive advisories that round 3 *did*
close were `handlebars` (pulled in by `ts-jest` only — test-time, never shipped)
and `protobufjs` (via `firebase-admin`'s gRPC stack; the advisories are
denial-of-service on descriptor parsing from untrusted `.proto` input, which this
app does not accept at runtime).

**Gate status.** The step is no longer `continue-on-error`; it is a blocking
ratchet that fails the build on any critical (`BASELINE_CRITICAL=0`). Highs are
deliberately not gated — Round 4 lowered them 45 → 3 without gating, and pinning
a high baseline would only encourage raising it later. Any new critical still
fails CI, which is the regression that matters.

---

## 5. A rare, unreproduced test flake in `validateRequest.live-routes.test.ts`

**Observed once**, during a full backend run on 2026-12-02:

```
● /api/ai — validator chains are enforced, not decoration
  › POST /api/ai/generate rejects a missing `text` with 400, not 500
    socket hang up
```

**Reproduction attempts that did NOT reproduce it** (all green):
- 12 consecutive isolated runs of the suite — 12/12 pass, 8/8 tests.
- 7 consecutive full-suite runs (`jest --runInBand`) — 7/7 pass,
  597 passed / 3 skipped.
- The suite paired with `ai-content-authz.test.ts` (the neighbouring
  DB-heavy suite) 3× — 3/3 pass.

**What it is not.** Postgres allows 100 connections and only 2 were in use at
measurement time, so this is not pool exhaustion. The route is not behind
`billedEndpointLimiter` (that applies only to `/sentiment/analyze` and
`/translate`), so it is not rate limiting. No request timeout is configured in
`app.ts`.

**Leading hypothesis.** The single occurrence happened while several other heavy
commands (full dashboard suite, Vite build, `tsc` across four workspaces) were
running concurrently in the same session. `socket hang up` means the connection
closed before a response was written — consistent with resource contention on
the test host rather than a defect in the code path. The assertion itself is
sound: `validateRequest` runs before the handler, so a missing `text` cannot
reach the billed vendor.

**Why it is recorded rather than "fixed".** Nothing here is a known defect, and
inventing a retry would mask a real failure if this ever becomes deterministic.
Because the backend baseline is now a hard `0`, a recurrence will fail CI
loudly with the exact test named — which is the correct outcome. If it recurs,
the next step is to capture `pg_stat_activity` at failure time and check whether
the `afterAll` `prisma.$disconnect()` in a *preceding* suite (there are 11
suites that call it on the shared singleton) is tearing down a connection pool
another suite is still using. That cross-suite teardown is a known landmine
already documented in `oauth-verify.test.ts`.

## 6. Dashboard surfaces still incomplete

The dashboard's main navigation is fully backed — dashboard, properties,
maintenance, payments, tenants, leases and documents all load with zero failed
API calls. The document library is complete: listing, upload, rename, delete,
download, move, tags, sharing, versions, bulk operations and folders are
implemented and covered by `backend/src/__tests__/document-crud.test.ts`; see
[docs/DASHBOARD_API_CONTRACT.md](DASHBOARD_API_CONTRACT.md#document-library-apidocuments-apifolders).

One secondary surface remains knowingly incomplete:

- **Admin navigation.** `/users`, `/roles`, `/permissions`, `/user-invitations`
  and `/reports` are linked in `Layout.tsx` but are not registered routes, and
  `role.routes.ts` defines `/roles` and `/permissions` while being mounted at
  `/api/roles`, so its real paths are `/api/roles/roles` and
  `/api/roles/permissions`.

It is not a correctness or security problem: the routes render the app's "Page
Not Found" screen. Turning them on is feature work, not cleanup.

### Service-worker cache scope (fixed 2026-12-03)

The previous `dashboard/public/sw.js` cached every GET response, including
authenticated `/api/*` JSON, forever after the first load. The visible symptom
was an uploaded document appearing in the database while the table stayed empty
until a hard reload; it also meant one user's API responses could be served to
the next user of the same browser. The worker now caches only same-origin static
assets (`/assets/`, `/static/`, script/style/font/image), never intercepts
`/api/`, `/uploads/` or `/socket.io/`, and navigations are network-first with the
cached shell as an offline fallback. The duplicate legacy
`dashboard/public/service-worker.js` was removed and
`pushNotificationService.ts` now registers the single `/sw.js`.

