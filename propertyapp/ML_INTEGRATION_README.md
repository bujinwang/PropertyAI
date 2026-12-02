# PropertyApp Insights Integration

This document describes how the PropertyFlow AI mobile app produces the insights on
the **Property Insights** screen (`src/screens/MLInsightsScreen.tsx`). The route and
screen name `MLInsights` are historical and kept for navigation stability.

## Two kinds of insight — do not confuse them

| Tab | Source | Network |
|---|---|---|
| Churn risk | `POST {ML_API_URL}/predict/churn` on the Flask service | yes |
| Maintenance cost | `POST {ML_API_URL}/predict/maintenance` on the Flask service | yes |
| Occupancy | `estimateOccupancy()` — rule-based, computed on device from rentals + active leases | no |
| Rent check | `estimateRent()` — rule-based, computed on device from the rental's own rent | no |

The occupancy and rent tabs are **not machine learning**. There is no trained
occupancy or rent model in this repository: `backend/src/predictive-analytics/api-simple.py`
exposes only `/health`, `/predict/churn`, `/predict/maintenance`, and
`/api/predict/tenant-issue`, and its `/health` response reports
`"mode": "rule_based_only"` with `"models_loaded": []`. Every estimate response
therefore carries `method: 'rule_based'` and a `basis: string[]` explaining how the
number was produced, and there is no `confidence` field to mistake for model
certainty.

## Architecture

### Service layer — `src/services/mlPredictionService.ts`

- `predictChurnRisk(data)` / `predictMaintenanceCosts(data)` — HTTP calls to the
  Flask API, with the same typed request/response shapes the backend returns.
- `predictBatchChurnRisk(tenantIds)` — fans out one request per tenant (the Flask
  service exposes no batch route).
- `estimateOccupancy(data)` — averages the change across the supplied historical
  periods and clamps to `[0, 1]`. Fewer than two periods means the current rate is
  carried forward with no trend, and `basis` says so.
- `estimateRent(data)` — compares the current rent against market data when it is
  supplied (`avgRentInArea`, else the median of `competitorRents`, rounded to the
  nearest \$25) and otherwise returns `marketComparisonAvailable: false` with an
  `unavailableReason`. It never invents a market rate.

### UI components — `src/components/ml/`

- `ChurnRiskCard.tsx` — risk level, probability, contributing factors, actions.
- `MaintenancePredictionCard.tsx` — predicted cost, category breakdown, urgency.
- `OccupancyEstimateCard.tsx` — current / next month / next quarter, delta, basis,
  recommendations, and a "Rule-based estimate" badge.
- `RentEstimateCard.tsx` — current rent and \$/sqft, then either the market
  comparison or a "Market comparison unavailable" panel with the reason.

### Screen — `src/screens/MLInsightsScreen.tsx`

Tabbed view with pull-to-refresh, loading and error states. Occupancy is computed as
active leases ÷ rentals for the portfolio; the rent tab lists up to 10 rentals by
their stored rent. Both read real data from `ENDPOINTS.RENTALS.LIST` and
`ENDPOINTS.LEASES.LIST` — there are no hardcoded sample rows.

## Usage

### Opening the screen

1. Property Manager Dashboard → **Property Insights**.
2. Churn and maintenance tabs call the Flask service; occupancy and rent are
   instant because they never leave the device.

### Calling the services directly

```typescript
import { mlPredictionService } from '@/services/mlPredictionService';

const churn = await mlPredictionService.predictChurnRisk({
  tenantId: 'tenant123',
  paymentHistory: { onTimePayments: 18, latePayments: 6, totalPayments: 24 },
  maintenanceRequests: 8,
  leaseMonthsRemaining: 3,
  communicationFrequency: 12,
});

const occupancy = await mlPredictionService.estimateOccupancy({
  propertyId: 'portfolio',
  currentOccupancyRate: 0.9,
  historicalData: [], // no history → carried forward, stated in `basis`
});

const rent = await mlPredictionService.estimateRent({
  rentalId: 'rental123',
  currentRent: 1800,
  propertyFeatures: { bedrooms: 2, bathrooms: 1, squareFeet: 1200, amenities: [] },
  location: { city: 'Austin', state: 'TX', zipCode: '78701' },
  // marketData omitted → marketComparisonAvailable: false
});
```

### Navigation

```typescript
// navigation/types.ts
export type RootStackParamList = {
  MLInsights: undefined; // historical name; screen title is "Property Insights"
};

navigation.navigate('MLInsights');
```

## ML API endpoints (Flask service)

`ML_API_URL` defaults to `http://localhost:5001` (`src/constants/api.ts`) and the
client uses exactly these paths:

- `GET /health` — model status; reports `"mode": "rule_based_only"`.
- `POST /predict/churn` — tenant churn risk.
- `POST /predict/maintenance` — maintenance cost prediction.

The older `/ml/...` paths and the `/ml/forecast/occupancy` /
`/ml/optimize/rent` routes described in earlier revisions of this document **do
not exist**. The client never calls them: occupancy and rent are estimated locally.

## Backend prediction details

### Churn

Inputs: payment history (on-time vs. late), maintenance request frequency, lease
months remaining, communication frequency.

Outputs: risk level (low/medium/high), probability, confidence, contributing
factors with impact, recommendations. The Flask implementation is rule-based; the
`confidence` it returns describes how far the inputs sit from its thresholds, not a
trained model's certainty.

### Maintenance

Inputs: property age and type, square footage, maintenance history, building
systems (HVAC, plumbing, electrical, roof), last service dates.

Outputs: predicted total cost, cost range, confidence, category breakdown with
urgency, timeline, recommendations.

## Privacy

Churn and maintenance requests are sent to the Flask service. Occupancy and rent
estimates are computed in the app from data the app already fetched from the
backend; they are never transmitted to the ML service. No tenant or property data
is persisted by the mobile app beyond what the screen displays.

## Error handling

```typescript
try {
  const prediction = await mlPredictionService.predictChurnRisk(data);
} catch (error) {
  // The service logs the failure; the screen shows "Failed to load insights."
  console.error('Prediction failed:', error);
}
```

The estimate methods cannot fail on the network — they have none. They do throw on
malformed input (for example a missing `location`), which the screen catches per
tab.

## Performance

- Churn/maintenance results are cached on the Flask side (15 minutes by default).
- Batch churn fans out one request per tenant; there is no batch route.
- Pull-to-refresh clears local state and re-fetches what the active tab needs.
- Estimates are synchronous arithmetic and need no loading state of their own.

## Testing

- `src/services/__tests__/mlPredictionService.test.ts` covers the two HTTP
  predictions (including the per-tenant fan-out) and both heuristics: trend
  projection, carry-forward without history, clamping, market-data present/absent,
  median fallback, and the assertion that `axios.post` is never called for an
  estimate.
- Manual check: open the dashboard → Property Insights → confirm the churn and
  maintenance tabs show the service error/loading states when the Flask API is
  down, while the occupancy and rent tabs still render their estimates with the
  "Rule-based estimate" badge and a truthful basis line.

## Future work

Real models are a separate project. If occupancy/rent models are trained and
deployed, add the Flask routes, switch the client methods to HTTP, and remove the
`method: 'rule_based'` labels — see `docs/KNOWN_LIMITATIONS.md` §2 for the record
of why the current behaviour is the honest one.

## Version history

- **v1.1.0** (2026-12-02) — Occupancy/rent relabelled as rule-based estimates;
  fabricated mock rows removed; card and method renames; endpoint list corrected.
- **v1.0.0** — Initial integration of churn and maintenance predictions and the
  insights screen (then named "ML Insights").
