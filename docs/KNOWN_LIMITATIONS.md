# Known Limitations — Blocked on Product Decisions

**Last verified:** 2026-12-01
**Status of the build:** all automated gates pass. The items below are **not**
bugs that a coding pass can close — each needs a product decision or new
infrastructure before code can be written against it. They are recorded here so
they are not mistaken for finished work.

---

## 1. Emergency Response module: two client models, no backend persistence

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

Neither matches the backend's actual `MaintenanceRequest` row. This accounts for
**the last 8 TypeScript errors in the monorepo** (`dashboard tsc` = 8), pinned in
CI at `BASELINE=8` in `.github/workflows/ci.yml`. They were deliberately left
visible rather than hidden behind `as any`.

**Decision needed:** build the real persistence layer (`EmergencyAlert`,
`EmergencyContact`, `IncidentReport`, `ResponseProtocol` Prisma models), then
delete one of the two client models and type the UI against it. Until then the
8 type errors are the accurate measure of the gap.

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
  and verified to apply and re-apply cleanly.
