# Known Limitations — Blocked on Product Decisions

**Last verified:** 2026-12-02
**Status of the build:** all automated gates pass. The items below are **not**
bugs that a coding pass can close — each needs a product decision or new
infrastructure before code can be written against it. They are recorded here so
they are not mistaken for finished work.

---

## 1. Emergency Response module — RESOLVED 2026-12-02 (backend persistence + tenancy)

> **Status: implemented.** All 21 handlers now read/write real Prisma rows,
> scoped to the Rental tenancy boundary; the two 501-producing read paths are
> gone and the previously stubbed 16 handlers are live. See
> `docs/EMERGENCY_RESPONSE_BACKEND.md` for the schema, authorization rules,
> wire adapter, and verification evidence. The historical duplicate-model
> analysis below is retained for context; the backend no longer returns 501s.

### Historical: two client models, no backend persistence

**What the UI claims vs. what exists.** `dashboard/src/components/emergency-response/*`
renders an alert dashboard, contact management, and incident reporting. The
backend can only serve part of that:

| Endpoint | Backend reality |
|---|---|
| `GET /api/emergency-response/alerts` | ✅ Implemented — returns `MaintenanceRequest` rows with `priority: EMERGENCY` |
| `GET /api/emergency-response/alerts/:id` | ✅ Implemented — same shape |
| everything else (16 handlers) | ❌ `501 Not Implemented` — see `backend/src/controllers/emergencyResponse.controller.ts:111-150` |

The 501s are deliberate. `backend/src/controllers/emergencyResponse.controller.ts`
documents that the previous implementation returned hardcoded fixtures (a fake
fire alarm in "Building A, Floor 3", fake contacts at `fire@emergency.gov`) and
only `console.log`ged its writes. Returning 501 is the honest answer: 200 would
claim a write that never happened.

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

**What still needs a decision:** the backend persistence layer
(`EmergencyAlert`, `EmergencyContact`, `IncidentReport`, `ResponseProtocol`
Prisma models) and the 16 `501` handlers. Unifying the client types does not make
those endpoints work — it only means the client no longer contradicts itself.
The unified client model is also *not* yet validated against a real server
response, because no server response exists to validate against.

---

## 2. Occupancy and rent "ML" predictions are deterministic heuristics

`propertyapp/src/services/mlPredictionService.ts` presents four predictions.
Two are real HTTP calls to the Flask service; two are arithmetic:

| Method | Behaviour |
|---|---|
| `predictChurn` / `predictMaintenance` | ✅ POST to the Flask API |
| `forecastOccupancy` (`:260-293`) | ❌ No HTTP call — `axios.post` is commented out. Returns `currentRate + trend` clamped to `[0.5, 0.99]`, with `confidence: 0.7` hardcoded |
| `optimizeRent` (`:298-340`) | ❌ No HTTP call — same pattern |

**There is nothing to call.** `backend/src/predictive-analytics/api-simple.py`
exposes `/health`, `/predict/churn`, `/predict/maintenance`, and
`/api/predict/tenant-issue` — no `/forecast/occupancy` or `/optimize/rent`. Its
`/health` response reports `"mode": "rule_based_only"` and `"models_loaded": []`,
and `backend/src/predictive-analytics/models/` contains no trained artifacts.

So implementing this requires **training and shipping models first**. Writing the
endpoint without a model would move the same hardcoded arithmetic to the server
and label it ML, which is worse than leaving it in place where it is visible.

**Decision needed:** either (a) train and deploy occupancy/rent models, then add
the two Flask routes and uncomment the client calls, or (b) accept these as
deterministic heuristics and rename the methods / relabel the UI so it does not
promise ML. Option (b) is a small, honest change; option (a) is a data-science
project.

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

## 4. Dependency vulnerabilities — the `npm audit` gate is still advisory

**Status: now a blocking ratchet, not a dead gate.** `npm audit` in
`.github/workflows/ci.yml` used to be `continue-on-error: true`, which meant it
printed findings that could never fail the build. It now **fails when the
critical count exceeds a pinned baseline of 2** — the same ratchet pattern the
test and type gates use. So a *new* critical breaks CI, while the two known
unfixable ones are tolerated and documented below.

**What was fixed (2026-12-02):** two rounds of *targeted*, in-range upgrades —
no semver-major bumps, no blanket `npm audit fix`.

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

**What remains.** Measured against `registry.npmjs.org` after both upgrade
rounds (the default mirror `registry.npmmirror.com` does not implement the audit
endpoint, so `npm audit` cannot run locally without `--registry`):

| Severity | Count |
|---|---|
| critical | 2 |
| high | 62 |
| moderate | 70 |
| low | 6 |
| **total** | **140** |

**Both remaining criticals are transitive and have no satisfiable patched
release** — these are the genuine hard cases, not skipped work:

- `proxy-addr@2.0.7` — **no patched release exists.** Express 4.22.3 still pins
  `~2.0.7`, and the advisory range is `1.1.0 - 2.0.7`, so even the newest
  express cannot clear it. Exploitable only when `trust proxy` is set with an
  over-broad subnet; this backend never sets `trust proxy`.
- `tar` — needs **≥8.0.2** to clear every advisory, and tar 8 requires Node ≥22.
  npm could not satisfy that against `@expo/cli`'s nested tar 7.x (the override
  left `invalid` entries and was withdrawn). `tar` runs at install time
  (prebuild extraction), never on a request path.

**Update (2026-12-02, Expo SDK 58 upgrade):** propertyapp moved from Expo
53 / RN 0.74 to Expo 58 / RN 0.88 / React 19, which updates most of the
expired Expo and React Native transitive packages. The two criticals above
remain: `proxy-addr` is pinned by express 4.x, and `tar@6.x` comes from
`@mapbox/node-pre-gyp` (bcrypt's install-time dependency). Current counts:
critical 2, high 59, moderate 87, low 5, total 153. See
`docs/EXPO-SDK-58-UPGRADE.md` for the upgrade details.

For context, the previously-alarming transitive advisories that round 3 *did*
close were `handlebars` (pulled in by `ts-jest` only — test-time, never shipped)
and `protobufjs` (via `firebase-admin`'s gRPC stack; the advisories are
denial-of-service on descriptor parsing from untrusted `.proto` input, which this
app does not accept at runtime).

**To make this a hard gate**, the tree needs a dedicated dependency-upgrade pass
(major bumps across Expo, OpenTelemetry, react-navigation, aws-sdk) with the four
workspaces re-verified after each step. That is the only way to flip
`continue-on-error` to `false` honestly.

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
