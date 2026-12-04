# Fabricated and unsupported data: market, pricing and analytics surfaces

Doc-only audit. No code was changed. This file is the only artifact.

| Field | Value |
| --- | --- |
| Audit date | 2026-12-04 |
| Repo HEAD | `71d8bf6a` (2026-12-04T16:16:46-06:00) |
| Working tree | Includes uncommitted edits by other agents: provenance marking in `backend/src/routes/marketIntelligence.routes.ts` and a new grounded market-analysis route in `backend/src/routes/ai.routes.ts`; a new `backend/src/services/marketAnalysis.service.ts`; a warning banner in `dashboard/src/pages/MarketIntelligenceScreen.tsx`. All line numbers below are from this working tree. |
| Method | Static read of the listed files plus `grep` over `backend/src` and `dashboard/src`. No endpoint was executed. Runtime claims (for example `NaN` rendering, HTTP 500 paths) are derived from the code paths, not from a live call. |
| Out of scope | `backend/prisma/schema.prisma`, migrations, `package.json`, dependency installation, any code change. |

## Verdict

1. **The screen does not read the router that was marked.** `dashboard/src/pages/MarketIntelligenceScreen.tsx` requests `/api/ai/summary`, `/api/ai/competitors`, `/api/ai/opportunities`, `/api/ai/trends` and `/api/ai/forecasts` (via `dashboard/src/services/marketIntelligenceService.ts:25-73`). Those handlers in `backend/src/routes/ai.routes.ts` return literal objects and carry **no** provenance header, field, or label. The `X-Data-Provenance: SYNTHETIC_DEMO` marking added to `marketIntelligence.routes.ts` is therefore invisible to this screen.
2. **No market, pricing, or analytics number in this audit is derived from a rent observation, a provider, or a model run.** They are literals, `Math.random()`, or rule-of-thumb constants. The single grounded computation in the tree is the new, uncommitted `POST /api/ai/listings/:rentalId/market-analysis`, which reads `Rental` and `Lease` rows and refuses below three comparables.
3. **There is no way to distinguish invented from imported data at the data layer.** `MarketData` has no source column (`backend/prisma/schema.prisma:707-719`), the three seeders insert invented rows with no source, and `backend/src` never reads the table. Every figure a user sees in these surfaces is generated in-process.

## Classification used

| Class | Meaning |
| --- | --- |
| **A. Sync fabrication** | A response is assembled from literals or `Math.random()`: competitors, valuations, comparables, alerts, forecasts, opportunities, ROI. |
| **B. Fabricated integrations** | Code calls an external API that does not exist for third-party callers. The call can only fail, or reach something unintended. |
| **C. Unlabeled heuristics** | A rule-based or constant number is presented as a prediction, with a confidence score or as AI analysis. |
| **D. Provenance gaps** | Nothing in the schema, response, or UI records where a number came from, so imported and invented data are indistinguishable. |

Each finding records: **what the user sees**, **what produced it**, **whether the response labels it** (estimate / AI / synthetic), and **blast radius** (dashboard screen or endpoint).

---

## 1. Surface map: what reaches users

| Dashboard entry | Request | Backend handler | Producer | User-facing label |
| --- | --- | --- | --- | --- |
| `MarketIntelligenceScreen` (`dashboard/src/App.tsx:260`) | `GET /api/ai/summary` | `ai.routes.ts:186` | literal object, `confidence: { score: 89, level: 'high' }` | Card wrapped in `AIGeneratedContent`; chip text `AI Generated Content` |
| same | `GET /api/ai/competitors` | `ai.routes.ts:1119` | 3 invented companies, literal shares/occupancy/units | `CompetitorActivityAnalysis` chip `85%` |
| same | `GET /api/ai/opportunities` | `ai.routes.ts:1201` | 3 opportunities, literal `estimatedROI` 15/25/18 | `ROI: 15%` chip, header chip `82%` |
| same | `GET /api/ai/trends` | `ai.routes.ts:1253` | 2750 vs 2641, +4.2%, 118 vs 100 | chip `AI Analysis Confidence 85%` |
| same | `GET /api/ai/forecasts` | `ai.routes.ts:1305` | 108 / 106 / 100.2 with confidences 82/79/86 | `AI-powered demand predictions with confidence indicators` |
| `AIInsightsDashboard` (`dashboard/src/App.tsx:258`) | `GET /api/ai/insights` | `ai.routes.ts:618` | 4 literal insights, confidence 0.92/0.78/0.89/0.95 | `InsightCard` renders a confidence percentage |
| same | `GET /api/ai/insights/summary` | `ai.routes.ts:772` -> `aiController.ts:287` | literals 15 / 5 / 92.5 | numeric dashboard tiles |
| `AutomatedAlertsSystem` (`components/AutomatedAlertsSystem.tsx:104`) | `GET /api/ai/alerts` | `ai.routes.ts:1394` | 2 literal alerts, timestamps `Date.now() - 2h` / `-24h` | alert list; no synthetic label |
| API clients only | `GET /api/ai/valuation`, `POST /api/ai/investment-analysis`, `GET /api/ai/rental-analysis` | `ai.routes.ts:1428/1462/1494` | literals; no dashboard caller found | none |
| API clients only | `POST /api/pricing/recommend-price` | `pricing.controller.ts:5` -> `pricing.service.ts` | constants; `confidence: 'Medium'` | `marketAnalysis` prose string |
| API clients only | `GET /api/market-data/comps/:propertyId` | `marketData.controller.ts:13` | outbound `api.zillow.com` call (fails) | error `Failed to get market data.` |
| API clients only | `GET /api/market-intelligence/*` | `marketIntelligence.routes.ts:47-303` | literals + `Math.random()` | `X-Data-Provenance` header + `dataProvenance` field (object bodies only) |
| API clients only | `GET /api/model-performance` | `routes/index.ts:141` -> `modelPerformance.controller.ts:11` | literal accuracy/precision/recall | none |
| Dead dashboard paths | `/analytics/pricing-recommendations`, `/analytics/market-data`, `/analytics/competitive-analysis` | no such backend mount (`routes/index.ts` mounts only `/tenant` analytics at line 106) | 404 | screen renders empty / fallback |

Two consequences worth stating plainly:

- The batch on `MarketIntelligenceScreen` is unauthenticated: `/summary`, `/competitors`, `/opportunities`, `/trends`, `/forecasts` are registered without `authenticateToken` (`ai.routes.ts:186`, `1119`, `1201`, `1253`, `1305`). `/alerts`, `/valuation`, `/investment-analysis`, `/rental-analysis`, `/market-intelligence` do require a token.
- The screen renders whatever the literals say, and labels all of it as AI analysis in component copy, independent of what the API actually did.

---

## 2. Class A: sync fabrication

### A1. Market summary: growth, occupancy, demand, recommendations
- **file:line** `backend/src/routes/ai.routes.ts:186` (route), `:193` (`confidence: { score: 89, level: 'high' }`), `:199` (`Northside district shows 12% rent growth potential`), `:208`/`:218` (recommendation confidences 85/92).
- **What the user sees** On the Market Intelligence screen: `4.2% quarter-over-quarter growth in rental rates`, `92%` occupancy, `remote-work demand +18%`, four key insights, an `AI Recommendations` section (`MarketSummaryCard.tsx:205`), and a chip reading `NaN% confidence` (see D4).
- **Producer** Literal object with a comment at `:185` saying `replaced with mock implementation for frontend compatibility`. No query, no model call, no provider.
- **Labeled?** No provenance of any kind in the response. The UI wraps it in `AIGeneratedContent` and a tooltip says the summary is generated by `AI analysis` (`MarketSummaryCard.tsx:313-314`).
- **Blast radius** `MarketIntelligenceScreen` -> `MarketSummaryCard`; unauthenticated endpoint.

### A2. Competitors: three invented companies, invented shares
- **file:line** `ai.routes.ts:1119`; occupancy `:1129/1151/1173` (0.94/0.89/0.91), activity confidence `:1140/1162/1184` (0.85/0.78/0.82), `marketShare` `:1143/1165/1187` (0.15/0.12/0.10); comment at `:1121` reads `Mock competitor data matching the exact frontend CompetitorData interface`.
- **What the user sees** A competitor map with three pins at fixed coordinates and the names `Downtown Luxury Rentals`, `Riverside Properties`, `City View Apartments`; rent ranges `2400-3200`, `2200-3000`, `2000-2800`; unit counts 45/32/28; `Increased rent by 3%` activity entries.
- **Producer** Literals.
- **Labeled?** No. The activity panel hardcodes a `85%` confidence chip (`CompetitorActivityAnalysis.tsx:139`).
- **Blast radius** `MarketIntelligenceScreen` -> `CompetitorAnalysisMap`, `CompetitorActivityAnalysis`; unauthenticated endpoint.

### A3. Opportunities with ROI
- **file:line** `ai.routes.ts:1201`; confidences `:1212/1224/1236` (87/92/89), `estimatedROI` `:1215/1227/1239` (15/25/18).
- **What the user sees** Opportunity cards including `Northside district showing 12% rent growth potential`, `ROI: 15%`, `ROI: 25%`, `ROI: 18%`, each with a confidence percentage and nested action items.
- **Producer** Literals.
- **Labeled?** No. Cards show a confidence number and the panel header claims `identified with potential ROI insights` (`MarketOpportunityAlerts.tsx:180`).
- **Blast radius** `MarketIntelligenceScreen` -> `MarketOpportunityAlerts` (ROI chips at `:236`, detail at `:345`/`:410`); unauthenticated endpoint.

### A4. Trends
- **file:line** `ai.routes.ts:1253`; average rent 2750 vs 2641, change 4.2% (`:1116-1119` in the marked router has similar values); occupancy 92 vs 91.9; demand growth 118 vs 100 (+18%).
- **What the user sees** Three trend tiles with prior-period deltas, plus a chip labelled `AI Analysis Confidence` with a hardcoded `85` (`MarketTrendsCharts.tsx:415`, label `:424`).
- **Producer** Literals.
- **Labeled?** No.
- **Blast radius** `MarketIntelligenceScreen` -> `MarketTrendsCharts`.

### A5. Demand forecasts
- **file:line** `ai.routes.ts:1305`; `predictedDemand: 108` with `confidence: { value: 82, level: 'high' }` (`:1312-1313`), then 106/79 (`:1325-1326`), 100.2/86 (`:1338-1339`).
- **What the user sees** `Q4 2025` demand 108 with an `82%` confidence band, `Next 6 Months` 106/79, `Next 4 Months` 100.2/86. Copy states `AI-powered demand predictions with confidence indicators` (`DemandForecastCharts.tsx:317`) and `High Reliability: Forecast confidence is above 80%` (`:475`); a tooltip claims the models use `time series analysis, regression modeling, and external data sources` (`:500`).
- **Producer** Literals. Confidence bands are computed from the supplied confidence as `value +/- value * (1 - confidence) * 0.5` (`DemandForecastCharts.tsx:133-139`), so they add visual precision to a made-up number.
- **Labeled?** No.
- **Blast radius** `MarketIntelligenceScreen` -> `DemandForecastCharts`.

### A6. Property valuation
- **file:line** `ai.routes.ts:1428`; `estimatedValue: 450000` (`:1430`), `confidence: 0.85` (`:1435`), comparables `123 Main St` 445000, `456 Oak Ave` 460000, `789 Pine Dr` 435000 with distance fields.
- **What the user sees** Wrapped in `{ success: true, data: ... }`; consumed by `marketIntelligenceService.getPropertyValuation` (`dashboard/src/services/marketIntelligenceService.ts:62`), which currently has no caller in the dashboard.
- **Producer** Literals. The request body is not read.
- **Labeled?** No.
- **Blast radius** API clients; no current screen.

### A7. Investment analysis
- **file:line** `ai.routes.ts:1462`; `totalInvestment: 1200000`, `projectedROI: 0.12` (`:1469`), `annualCashFlow: 85000`, `breakEvenYears: 8.5`, `riskScore: 0.65` (`:1472`).
- **What the user sees** ROI, cash flow, break-even and risk score for whatever `propertyIds` the caller sends; the ids are echoed, not validated or looked up.
- **Producer** Literals.
- **Labeled?** No.
- **Blast radius** API clients (`marketIntelligenceService.getInvestmentAnalysis` has no dashboard caller).

### A8. Rental market analysis
- **file:line** `ai.routes.ts:1494`; `averageRent: 2750` (`:1500`), `medianRent: 2650`, `rentGrowth: 0.042`, `occupancyRate: 0.92`, `daysOnMarket: 18`, `demandScore: 0.88` (`:1505`).
- **What the user sees** A market analysis for the `location` string passed in; every location returns the same numbers (the handler echoes the name).
- **Producer** Literals.
- **Labeled?** No.
- **Blast radius** API clients.

### A9. Market alerts
- **file:line** `ai.routes.ts:1394`; first alert claims a named competitor `increased prices by 3%`; second alerts a new competitor entering the area; `createdAt` is `Date.now() - 2h` and `Date.now() - 24h`.
- **What the user sees** `AutomatedAlertsSystem.tsx:104` renders them as current alerts. Because timestamps are relative to now, the same invented events look fresh on every request.
- **Producer** Literals plus the current clock.
- **Labeled?** No.
- **Blast radius** `AutomatedAlertsSystem` component. Adjacent bug: the same component requests `/api/ai/alerts/settings` (`:118`) and `/api/ai/alerts/:id/action` (`:129`), which are not registered in `ai.routes.ts` (the route list ends at `/alerts`, `/valuation`, `/investment-analysis`, `/rental-analysis`, `/communication/*`, `/recommendations`) and therefore 404.

### A10. AI insights (inline handler wins)
- **file:line** `ai.routes.ts:618`; insights `Rent Price Optimization` (`confidence: 0.92`, `:635`), `Maintenance Response Time Improvement` (0.78, `:662`), `Tenant Satisfaction Score Decline` (0.89, `:688`), fourth insight at 0.95. Comment `Generate mock insights based on query parameters` (`:627`).
- **What the user sees** `AIInsightsDashboard` cards, each with a confidence percentage and recommendation actions; some descriptions state measured changes (`average maintenance response time has increased by 15% this month`) that no query produced.
- **Producer** Literals; filtering/sorting only.
- **Labeled?** No API provenance; the page/component copy frames the cards as AI insights.
- **Blast radius** `AIInsightsDashboard`; unauthenticated endpoint.

### A11. Insights dashboard summary, categories, regeneration
- **file:line** `backend/src/controllers/aiController.ts:287` (`totalInsights: 15` at `:291`, `highPriorityCount: 5`, `avgConfidence: 92.5` at `:293`, category counts `{ operational: 8, financial: 4, tenant_satisfaction: 3 }`), `:303` (same counts), `:318` (regenerated insight confidence `97` at `:334`). Comments: `Mock data for now` (`:289`, `:305`), `Mock regeneration for now` (`:322`).
- **What the user sees** Dashboard tiles: 15 insights, 92.5% average confidence, category counts. `aiController.getInsights` (`:153`, comment `Placeholder for AI Insights Dashboard` at `:152`) is shadowed at runtime by the inline `/insights` handler registered earlier (`ai.routes.ts:618` vs `:772`).
- **Producer** Literals.
- **Labeled?** No.
- **Blast radius** `/api/ai/insights/summary`, `/api/ai/insights/categories`, `/api/ai/insights/:id/regenerate`; dashboard uses the summary path (`AIInsightsDashboard.tsx:54` loads `/ai/insights`; `aiInsightsService.ts:35/48`).

### A12. Investment analysis returns different numbers on every call
- **file:line** `backend/src/routes/marketIntelligence.routes.ts:253` (route), `:260` `roi: Math.random() * 15 + 5`, `:261` `cashFlow: Math.random() * 1000 + 500`, `:262` `appreciation: Math.random() * 8 + 2`; `confidence: 0.81` at `:266`.
- **What the user sees** A POST to `/api/market-intelligence/investment-analysis` returns ROI 5-20%, cash flow 500-1500/month, appreciation 2-10%, and a `riskLevel: 'moderate'` with confidence 0.81. Two identical requests disagree.
- **Producer** `Math.random()`.
- **Labeled?** Partly: this router sets `X-Data-Provenance: SYNTHETIC_DEMO` and adds `dataProvenance` to the object body (see section 6). The random numbers are still presented as an analysis.
- **Blast radius** API clients; the dashboard does not call this router.

### A13. The rest of the placeholder router
- **file:line** `marketIntelligence.routes.ts:47-303`: `averageRent: 2450` (`:50`), five-year forecast `0.88/0.79` and `0.92/0.73` (`:175-199`), `estimatedValue: 485000` with three comparables (`:234`), `averageRent: 2450` again (`:282`), competitor names `Metro Properties`, `Urban Living Co` (`:85-143`), alerts with relative timestamps (`:303`).
- **What the user sees** A coherent `2450 averageRent` world across endpoints, with confidence values 0.73-0.87.
- **Producer** Literals (plus the `Math.random()` in A12).
- **Labeled?** Yes at the transport layer: `SYNTHETIC_PROVENANCE` (`:29`), headers (`:36-42`), body field on object responses. Not rendered by any UI.
- **Blast radius** API clients and the composed proxy endpoints `/api/ai/market-intelligence*` (see X15).

---

## 3. Class B: fabricated integrations

**B1. Zillow comps.** `backend/src/services/zillow.service.ts:26` `getComps` calls `https://api.zillow.com/v1/property/${rentalId}/comps` (`:28`) with `zws-id` and `count: 5`. Zillow's public API program was retired in 2021: third-party developers can no longer obtain keys or call its data endpoints, and that URL is not a service. `ensureKey` throws `Zillow API key is not defined` (`:20`) when `ZILLOW_API_KEY` is unset; `backend/.env.example` has no `ZILLOW_API_KEY` at all (only `ML_API_URL` at `:39`), while the local `backend/.env:37` has `ZILLOW_API_KEY=placeholder_zillow_api_key`, so local runs pass the key check and fail at the network call instead.
Reachability: `GET /api/market-data/comps/:propertyId` (`backend/src/routes/marketData.routes.ts:6`) is mounted at `/api/market-data` (`backend/src/app.ts:189`) with **no auth**, calls `marketDataService.getComps` (`marketData.controller.ts:13`), which awaits Zillow first (`backend/src/services/marketData.service.ts:6`). Any throw is caught in the controller and returned as `500 { error: 'Failed to get market data.' }`; a request without `propertyId` returns `400 Missing required fields.` The same Zillow call is attempted from `pricing.service.ts:15`, where the throw is swallowed and replaced by constants (C1).

**B2. Apartments.com comps is a stub, not a call.** `backend/src/services/apartmentsComService.ts:135-150` performs no HTTP: it logs and returns `comparables: []` with `message: 'Apartments.com comparable properties feature not yet implemented'` (`:144-145`). It is unreachable through `marketData.service.getComps` because Zillow throws first (`marketData.service.ts:6-7`).

**B3. Apartments.com writes target a URL that does not exist.** `apartmentsComService.ts:7` `APARTMENTS_COM_API_URL = 'https://api.apartments.com/v1'`, bearer token from `APARTMENTS_COM_API_KEY` (`:10`), used by `publishToApartmentsCom` (`:75`), `updateApartmentsComListing` (`:96`), `removeFromApartmentsCom` (`:117`); each throws `AppError` on non-2xx. Apartments.com publishes no public v1 listings/comps API for third parties, so these calls can only fail or hit something unintended. `.env.example` has no `APARTMENTS_COM_API_KEY`; `backend/.env:42` has the placeholder `your_apartments_com_api_key`.

**B4. A second Zillow client, and a fake publish success that users can reach.** `backend/src/services/zillowService.ts:4` defines a second `https://api.zillow.com/v1` client (Bearer `ZILLOW_CLIENT_SECRET` at `:7`), with `publishToZillow` POSTing `/listings` (`:44-63`), `updateZillowListing` (`:65`), `removeFromZillow` (`:86`). Separately, `backend/src/services/zillow.service.ts:38-41` `publish` only `console.log`s and returns `{ success: true, message: 'Published to Zillow' }`; `backend/src/services/trulia.service.ts:3-4` and `backend/src/services/realtor.service.ts:3-4` do the same for Trulia and Realtor.com. `POST /api/publishing/publish` (`backend/src/routes/publishing.routes.ts:6`, no auth) reaches the fake path via `publishing.controller.ts:8` -> `publishing.service.ts:7-17`, so a caller is told three listings were published when no request left the process.

**B5. Why the failure is quiet.** In both integration families the error handling is either a blanket 500 with a generic message (`marketData.controller.ts:12-17`) or a `console.warn` followed by fallback data (`pricing.service.ts:16-19`). No response reports that an integration is unconfigured, retired, or absent.

---

## 4. Class C: unlabeled heuristics

**C1. Pricing fallback presented as market analysis.** `backend/src/services/pricing.service.ts:55-91` computes rent from constants: base 1200 + 200/bedroom + 100/bathroom + 0.5/sqft over 800, with a 5% age adjustment and fixed amenity adders (pool 100, gym 50, parking 75, air conditioning 50). It returns `marketAnalysis: 'Fallback pricing based on property specifications and local market averages'` (`:88`) although the function never reads the address: `location` is computed at `:8` and `getFallbackMarketData` at `:45` is unused. Confidence is the literal string `'Medium'` (`:89`). The AI branch, when reached, overwrites this with `confidence: 'High'` unconditionally (`:33`) and `marketAnalysis: 'Based on AI analysis and market data'` (`:32`). The market data it tries to attach is `{ zillow, apartmentsCom }` (from `marketDataService.getComps`), not the `avgRentPerSqFt` shape the constants suggest.
Reachability: `POST /api/pricing/recommend-price` (`backend/src/routes/pricing.routes.ts:6`, **no auth**, mounted at `routes/index.ts:145`) -> `pricing.controller.ts:5`. The AI branch calls `${PREDICTION_API_URL}/predict` (`predictiveAnalytics.service.ts:391`), a route that neither Flask app exposes (C2), so in practice the handler returns the fallback and labels it `Medium`.

**C2. The prediction API is configured but has no /predict route.** `backend/src/services/predictiveAnalytics.service.ts:15-23` documents that the old hardcoded `localhost:5000/predict` served nothing and that the endpoint is now `PREDICTION_API_URL`, failing fast when unset (`requirePredictionApi`, `:26-33`). The two Flask apps under `backend/src/predictive-analytics/` expose `/predict/churn`, `/predict/maintenance`, `/api/predict/tenant-issue`, `/api/predict/anomaly`, `/api/predict/financial-forecast` (`api-simple.py:30`, `:125`, `:225`; `api.py:73`, `:148`, `:198`) — **no `/predict`**. So `getPriceRecommendation` (`:389-399`) and `predictTenantScreeningIssues` (`:406-415`) can only throw; the pricing service catches and falls back.

**C3. Confidence numbers that encode one input.** Churn fallback: payment below 90% of a three-month average +0.25, maintenance count >5 +0.2 / >3 +0.1, tenure <6 months +0.15 / >24 months -0.1, thresholds high >=0.7, medium >=0.4. Maintenance fallback: HVAC 3500/2000/800 by age, plumbing 2500/1500/600, electrical 2000/1000/500; `confidence` is `propertyAge > 15 ? 0.8 : 0.85` (`:326`) and `timeframe: 'next_quarter'` (`:327`). To its credit the response carries `modelUsed: 'rule_based_fallback'` (`:330`), which is the only honesty marker in this family — and it is machine-readable only, not shown in any UI.

**C4. A model call with no data.** `getTenantScreeningAlerts` (`predictiveAnalytics.service.ts:417-431`) builds a prompt from `JSON.stringify({})` (`:420`, with the comment `In a real scenario, you'd pass actual tenant data here`), calls `aiOrchestrationService.generateText` (`:425`), and `JSON.parse`s the result (`:427`). The output is a model's invention about tenants it was never shown; the parse also throws if the model wraps JSON in prose.

**C5. The repo's own model artefacts do not support the accuracy claims.** `backend/src/predictive-analytics/models/` is empty (`ls` shows no files). `api-simple.py:20-27` returns `models_loaded: []` and `mode: 'rule_based_only'`; `api.py` falls back to rule-based for the same reason. `anomaly_detection.py:152` records `accuracy: 0.95` with the inline comment `# Approximation`, plus precision 0.90, recall 0.85, F1 0.87 — literals. `tenant_behavior.py:207` does compute `accuracy_score` on its own train/test split, but on data generated in-file, and nothing serves that number through an endpoint (the only TypeScript caller of the Python API is `backend/src/utils/predictiveModels.ts:74`).

**C6. Stated model performance is fabricated in the API.** `backend/src/controllers/modelPerformance.controller.ts:11-30` returns two records with `accuracy: 0.92` / `0.88`, `precision: 0.89` / `0.85`, `recall: 0.94` / `0.90`, `f1Score: 0.91` / `0.87`, under the comment `Placeholder for model performance tracking` (`:7`). Mounted at `/api/model-performance` (`routes/index.ts:141`). No dashboard consumer was found, but the endpoint states those numbers as fact.

**C7. The UI invents its own confidence.** `MarketTrendsCharts.tsx:415` passes `confidence={85}` with the label `AI Analysis Confidence` (`:424`); `MarketOpportunityAlerts.tsx:172` passes `82`; `CompetitorActivityAnalysis.tsx:139` passes `85`. These values are unrelated to the response payload. `useMarketIntelligence.ts:320` derives `const accuracy = Math.min(avgConfidence * 1.1, 95); // Cap at 95%` under the comment `Calculate accuracy based on confidence levels and historical performance`; there is no historical performance data in the repo. That hook (`:310-328`) has no consumer outside its own file.

---

## 5. Class D: provenance gaps

**D1. `MarketData` cannot express where a number came from.** `backend/prisma/schema.prisma:707-719`: `id`, `averageRent`, `location`, `vacancyRate`, `bedrooms`, `dataDate`, `propertyType`. No `source`, `sourceUrl`, `importedAt`, `verifiedAt`, or `createdBy`. Unique key `(location, dataDate, propertyType, bedrooms)` means a seeded row and an imported row for the same key cannot coexist.

**D2. The table is seeded with invented rows and is never read.** `backend/prisma/seed.ts:405-446` inserts three rows — `San Francisco, CA` 3500.00 / 0.05 / 1BR, `San Francisco, CA` 4200.00 / 0.04 / 2BR, `New York, NY` 3200.00 / 0.06 / 1BR — all with `dataDate: 2025-01-01` and no source. `backend/prisma/seed/data/marketData.ts:14-31` adds two more (2050.00 / 0.05, 2150.00 / 0.04) from `properties[0].city/state`; `backend/prisma/seed-enhanced.ts:479` also creates rows. `grep -rn 'prisma.marketData' backend/src` returns **zero** reads: the table is write-only, and `marketData.service` uses HTTP, not the database.

**D3. Responses carry no stable provenance contract.** Only `marketIntelligence.routes.ts` emits `X-Data-Provenance`; the endpoints the dashboard actually calls emit none. `dashboard/src` contains zero references to `dataProvenance` or `X-Data-Provenance`, so even the marked router's signal would be discarded if a client switched to it.

**D4. Shape mismatch makes the one confidence label unusable.** `/api/ai/summary` returns `confidence: { score: 89, level: 'high' }` (`ai.routes.ts:193`), while the dashboard types it as `number`: `AIContent.confidence: number` (`dashboard/src/types/ai.ts:14-20`), with `AISummary extends AIContent` (`dashboard/src/types/market-intelligence.ts:107-114`). `MarketSummaryCard.tsx:130` passes `confidence={summary.confidence}` to `AIGeneratedContent`, which renders `${Math.round(confidence)}% confidence` (`design-system/components/ai/AIGeneratedContent.tsx:196`) and colors it with comparisons like `confidence >= 80` (`ConfidenceIndicator.tsx:73-77`). At runtime the object rounds to `NaN`: the card shows `NaN% confidence` with a red bar, while its recommendations read `recommendation.confidence?.value || 0` (`MarketSummaryCard.tsx:225`) and therefore show `0%`. `/opportunities` and `/forecasts` do match `{ value, explanation }` / `{ value, level }`; only `/summary` diverges.

**D5. The warning banner and the router docstring named the wrong source (corrected in this change set).** At audit time `MarketIntelligenceScreen.tsx:186-197` said every figure on the screen comes from `backend/src/routes/marketIntelligence.routes.ts`, which was false: the screen calls `/api/ai/*` (`marketIntelligenceService.ts:25-73`), specifically the duplicate block registered after `export default router`. `marketIntelligence.routes.ts:10-13` said the router was `kept only because that screen still consumes it`, which was also false. Both statements overstated the marking's reach: the block the screen actually reads has no provenance marking at all. The banner's suggested path (`Compliance -> Market analysis`) pointed at the compliance panel and `/api/ai/listings/:rentalId/market-analysis` route that were uncommitted at audit time; they ship in the same change set. The screen comment and the router docstring were rewritten to name `/api/ai/*` as the real source. What remains true: the marking reaches no user, because the screen ignores headers and does not read the marked router.

**D6. A mock market service ships in the bundle.** `dashboard/src/services/mockMarketIntelligenceService.ts` (values such as `12% demand increase`, `Premium Properties LLC` at `15.2%` share) is exported and imported by nothing. Dead code, but it is indistinguishable from a working service to a reader and it advertises the same invented world.

---

## 6. Mitigation already in the tree: marked, not fixed (provenance grade C)

`backend/src/routes/marketIntelligence.routes.ts` was changed by the lead during this audit. What it now does:

- a router-level middleware sets `X-Data-Provenance: SYNTHETIC_DEMO`, `X-Data-Provenance-Note: 'Illustrative placeholder values, not market data. Do not use for pricing decisions.'`, `Deprecation: true`, and `Link: </api/ai/listings/:rentalId/market-analysis>; rel="successor-version"` on every route (`:35-44`);
- object-shaped bodies also carry `dataProvenance: 'SYNTHETIC_DEMO'` plus a note (`SYNTHETIC_PROVENANCE`, `:29-33`, spread at `:58`, `:78`, `:220`, `:246`, `:269`, `:296`); array-shaped responses (`/competitors`, `/opportunities`, `/trends`, `/forecasts`, `/alerts`) keep the header only;
- `backend/src/__tests__/market-intelligence-provenance.test.ts` locks the header and the body field (5 tests, reported green by the lead).

Assessment: **mitigation, not a fix.** The numbers are still invented, still served, still unauthenticated for the AI mirror, and still not read by any UI. This is a grade C provenance state: declared at the transport layer, not verified end-to-end, not rendered, not enforced. Gaps:

1. The consumer that matters (`MarketIntelligenceScreen`) does not call this router, so the marking reaches no user.
2. `/investment-analysis` still randomises ROI on every call (`:260-262`); a provenance header does not make a random number an analysis.
3. No UI reads the header or the field; `dashboard/src` has zero references.
4. The advertised successor was uncommitted working-tree code at audit time (`ai.routes.ts:995-1114`, `backend/src/services/marketAnalysis.service.ts`); on HEAD `71d8bf6a` the `Link` target 404s. It ships in the same change set as this note, so the 404 is a property of the audit snapshot, not of the release. The successor itself is grounded (`MINIMUM_COMPARABLES = 3`, `ACHIEVED_WINDOW_MONTHS = 24`, real `prisma.rental.findMany` at `:290` and `prisma.lease.findMany` at `:329`, 409 on thin samples).
5. The header's claim that the router is kept because the screen consumes it was false and has been corrected (D5); the screen reads the duplicate `/api/ai/*` block instead.

---

## 7. Other hardcoded responses in routes/controllers (15 most user-visible)

Only two `Math.random()` call sites exist in `backend/src/routes` + `backend/src/controllers`: `marketIntelligence.routes.ts:260-262` (A12) and `userController.ts:100` (a temp-email fallback, not market data). The rest of this list is literal-return fabrication.

| # | Endpoint (consumer) | file:line | Invented content | Labeled? | Exposure |
| --- | --- | --- | --- | --- | --- |
| X1 | `GET /api/ai/summary` (MarketIntelligenceScreen) | `ai.routes.ts:186` | 4.2% growth, 92% occupancy, 89 confidence | no | unauthenticated |
| X2 | `GET /api/ai/competitors` (screen) | `ai.routes.ts:1119` | 3 firms, 45/32/28 units, 15/12/10% share | no | unauthenticated |
| X3 | `GET /api/ai/opportunities` (screen) | `ai.routes.ts:1201` | ROI 15/25/18%, confidence 87/92/89 | no | unauthenticated |
| X4 | `GET /api/ai/trends` (screen) | `ai.routes.ts:1253` | 2750 vs 2641, +18% demand | no | unauthenticated |
| X5 | `GET /api/ai/forecasts` (screen) | `ai.routes.ts:1305` | 108/106/100.2 with 82/79/86 confidence | no | unauthenticated |
| X6 | `GET /api/ai/valuation` | `ai.routes.ts:1428` | 450000, 3 comparables, 0.85 | no | token |
| X7 | `POST /api/ai/investment-analysis` | `ai.routes.ts:1462` | 1.2M, 12% ROI, 85000 cash flow, 8.5y, 0.65 risk | no | token |
| X8 | `GET /api/ai/rental-analysis` | `ai.routes.ts:1494` | 2750/2650/4.2%/92%/18 days/0.88 demand | no | token |
| X9 | `GET /api/ai/alerts` (AutomatedAlertsSystem) | `ai.routes.ts:1394` | competitor price move + inquiry +25%, timestamps relative to now | no | token |
| X10 | `GET /api/ai/insights` (AIInsightsDashboard) | `ai.routes.ts:618` | 4 insights, confidence 0.92/0.78/0.89/0.95 | no | unauthenticated |
| X11 | `GET /api/ai/insights/summary` | `ai.routes.ts:772` -> `aiController.ts:287` | 15 insights, 5 high priority, 92.5% avg confidence | no | token? (controller route, no auth on line 772) |
| X12 | `GET /api/ai/insights/categories` | `ai.routes.ts:773` -> `aiController.ts:303` | 8/4/3 counts, identical totals | no | unauthenticated |
| X13 | `POST /api/ai/insights/:id/regenerate` | `ai.routes.ts:774` -> `aiController.ts:318` | confidence 97, `(Updated)` title | no | unauthenticated |
| X14 | `GET /api/model-performance` | `routes/index.ts:141` -> `modelPerformance.controller.ts:11` | accuracy 0.92/0.88, precision, recall, F1 | no | unauthenticated |
| X15 | `GET /api/ai/market-intelligence` (+ `/competitors`, `/opportunities`, `/trends`, `/forecasts`) | `ai.routes.ts:777-820` | no data at all: `{ success, data: { message: '...' } }` placeholders | no | token |

Outside the cap, same pattern: `backend/src/controllers/notificationController.ts:13/22/31` returns `{}` with the comment `Placeholder` for create/get/mark-read (mounted at `/api/notifications`), and `backend/src/routes/marketIntelligence.routes.ts` `publish`-style endpoints return fixed success messages.

---

## 8. One-page risk summary for a landlord or auditor

**What you would be told, and whether it is true**

| What the screen/API says | What produced it | Is it true? |
| --- | --- | --- |
| `4.2% quarter-over-quarter growth in rental rates` | literal in `ai.routes.ts:186` | No source exists. Not a measured change. |
| Three named competitors, their rents, occupancy, unit counts and market share | literals in `ai.routes.ts:1119` | The companies and numbers are invented. |
| `ROI: 15%` (and 25%, 18%) for opportunities | literals in `ai.routes.ts:1201` | No investment model, cost, or observation. |
| Demand forecast `108` for Q4 2025 at `82%` confidence, bands included | literals in `ai.routes.ts:1305` | No forecast model was run; the band is arithmetic on the invented confidence. |
| `estimatedValue: 450000` for a property | literal in `ai.routes.ts:1428` | The request is not even read. |
| `projectedROI: 0.12`, `breakEvenYears: 8.5`, `riskScore: 0.65` | literals in `ai.routes.ts:1462` | Property ids are echoed, not evaluated. |
| `Rent Price Optimization ... 92% confidence` | literal in `ai.routes.ts:618` | No analysis ran. |
| `confidence: Medium / High` on a price | constants/string in `pricing.service.ts:33/89` | The number comes from bedroom/bathroom/sqft constants; the label is a fixed string. |
| `Fallback pricing based on ... local market averages` | `pricing.service.ts:88` | The function never reads the location; every address yields the same result for the same features. |
| A price recommendation from `POST /api/pricing/recommend-price` | `pricing.service.ts` fallback | It is a lookup table dressed as market analysis, and the endpoint has no auth. |

**What an auditor can and cannot establish from the repo**

- Cannot: whether any displayed average rent, vacancy, forecast, or comp came from an import. `MarketData` has no source column (D1) and is never read (D2).
- Cannot: whether a number was AI-generated. No response except the marked router declares provenance, and the AI-disclosure middleware is not applied to these mock routes.
- Can: date the invention. Literal values are stable across requests; `marketIntelligence.routes.ts` investment ROI changes on every call (A12); `/alerts` and `/insights` timestamps are relative to the request time, so they always look current.
- Can: reproduce the mismatch. `/api/ai/summary` returns an object where the UI expects a number, so the card shows `NaN% confidence` and its recommendations show `0%` (D4).

**Decisions this data would wrongly influence.** Rent setting (A1, A3, C1), competitor response (A2, A9), investment/ROI (A7, A12), maintenance budgeting (C3), tenant screening alerts (C4), and any statement to an investor or auditor that a market figure was observed.

**The one grounded surface.** `POST /api/ai/listings/:rentalId/market-analysis` (working tree only, uncommitted): asks the operator's own `Rental` and `Lease` rows, returns nearest-rank percentiles (no interpolation), refuses with 409 when both the asking and achieved series have fewer than 3 observations, and stamps `summary.source` as `MODEL` or `DETERMINISTIC`. If a figure is needed for a real decision today, that is the only code path in the repo that can support it.

---

## 9. Prioritized follow-up

Disposition vocabulary: **replace** (grounded computation), **relabel** (keep but mark heuristic/non-AI), **flag** (gate behind a feature flag and hide by default), **delete**.

| Priority | Item | Disposition | Acceptance |
| --- | --- | --- | --- |
| **P0** | MarketIntelligenceScreen consumes 5 fabricated `/api/ai/*` endpoints (A1-A5) | replace (or flag off until replaced) | Screen requests no endpoint that returns literals; empty state names the grounded alternative. |
| **P0** | `/api/ai/summary|competitors|opportunities|trends|forecasts|insights|alerts` carry no provenance and are mostly unauthenticated (X1-X10) | delete, or relabel by mirroring `SYNTHETIC_PROVENANCE` on every route | Response has header + body provenance, or the route is gone; auth required on anything served. |
| **P0** | `Math.random()` ROI in `/api/market-intelligence/investment-analysis` (A12) | delete | No randomised financial figure remains in any route. |
| **P0** | Discounted valuation / investment / rental-analysis endpoints with no data source (A6-A8) | delete | Endpoints removed or replaced by the grounded CMA; no 450000-style literal remains. |
| **P0** | `/api/pricing/recommend-price` returns constants labelled `High`/`Medium` and `local market averages` (C1) | relabel as heuristic + require auth; replace later | Response says heuristic, no address claim, auth enforced. |
| **P0** | `/api/model-performance` returns literal accuracy 0.92/0.88 (C6, X14) | delete | Endpoint removed or backed by a real evaluation artefact; no literal metrics. |
| **P1** | Zillow and Apartments.com integrations (B1-B3) | delete the HTTP paths; keep the stub response if a feature needs the shape | No code references `api.zillow.com` or `api.apartments.com`; no key is required to import modules. |
| **P1** | Fake publish success `Published to Zillow/Trulia/Realtor.com` (B4) | delete or relabel as `not configured` | `/api/publishing/publish` fails closed or reports `not integrated`. |
| **P1** | `/summary` confidence shape vs dashboard type (D4) | replace (contract fix) | Card shows a real number or no chip; no `NaN`/`0%`. |
| **P1** | `MarketData` has no source column and seeds are invented (D1-D2) | replace (schema change owned by schema owner) + relabel seed rows | Migration adds source/import provenance; seeds tagged `SYNTHETIC`; readers can filter. |
| **P1** | Hardcoded UI confidence 85/82/85 and `accuracy = confidence * 1.1` (C7) | delete the hardcoded chips; delete the unused hook or compute a real metric | No confidence number originates in a component; no invented accuracy formula. |
| **P1** | Banner and docstring attribute the screen to the wrong router (D5) | relabel (correct the text) | Banner names `/api/ai/*` or is removed once the screen is rewired. |
| **P2** | `getTenantScreeningAlerts` prompts a model with `{}` (C4) | delete the endpoint or require real input | No model call with an empty payload; 400 when data is absent. |
| **P2** | Python `accuracy: 0.95 # Approximation` and empty `models/` (C5) | relabel/delete the performance block | No literal accuracy/performance record; `/health` reflects reality. |
| **P2** | Dead `mockMarketIntelligenceService.ts`, unused hooks, duplicate Zillow modules (D6, B4) | delete | One client per integration; no unused mock service in the bundle. |
| **P2** | Tests: nothing asserts the literals, only the marking (A1-A13) | add tests that fail if a literal returns | A regression test per removed endpoint or per provenance header. |

---

## 10. Acceptance checklist for the follow-up ticket

**P0 — stop the false claims reaching users**

- [ ] `MarketIntelligenceScreen` makes zero requests to `/api/ai/summary`, `/competitors`, `/opportunities`, `/trends`, `/forecasts` (grep the file for those five paths).
- [ ] Every remaining response in `backend/src/routes/ai.routes.ts` that returns a literal figure carries `X-Data-Provenance` and, for object bodies, a provenance field; array bodies document why the header is the only signal.
- [ ] `authenticateToken` is present on every `/api/ai` market route that remains (today: `:186`, `:1119`, `:1201`, `:1253`, `:1305` have none).
- [ ] No `Math.random()` remains under `backend/src/routes` or `backend/src/controllers` (today: `marketIntelligence.routes.ts:260-262`; `userController.ts:100` is a temp-email value and is out of scope).
- [ ] `POST /api/pricing/recommend-price` no longer returns `confidence: 'High'` or an AI/market-analysis claim with constants; it is authenticated.
- [ ] `/api/model-performance` no longer returns literal accuracy/precision/recall.

**P1 — remove or label the remaining surfaces**

- [ ] `grep -rn 'api.zillow.com\|api.apartments.com' backend/src` returns zero hits (or only a documented disabled adapter behind a flag that fails closed).
- [ ] `POST /api/publishing/publish` cannot return `Published to ...` without an outbound request.
- [ ] `/api/ai/summary` either returns `confidence: number` or the dashboard stops rendering a confidence chip; `AIGeneratedContent` never receives an object.
- [ ] `X-Data-Provenance`/`dataProvenance` is consumed by at least one UI (banner or badge) or the marking is documented as API-only.
- [x] The screen comment and `marketIntelligence.routes.ts` docstring name the correct data source (D5); the visible banner text never named a file.
- [ ] `MarketData` readers (if any) can distinguish `SYNTHETIC` from imported rows; if the table stays write-only, the ticket says so and deletes the seed rows or labels them.

**P2 — cleanup and regression**

- [ ] `backend/src/predictive-analytics/models/` empty state is reflected in docs and `/health`; no response implies a loaded model.
- [ ] Performance records contain no literal `accuracy` values.
- [ ] Hooks/components do not synthesize confidence (`MarketTrendsCharts.tsx:415`, `MarketOpportunityAlerts.tsx:172`, `CompetitorActivityAnalysis.tsx:139`, `useMarketIntelligence.ts:320`).
- [ ] Dead code removed: `mockMarketIntelligenceService.ts`, unused `useForecastAccuracy`/`useMarketTrendAnalysis`/`useCompetitorComparison`, duplicate `zillowService.ts`.
- [ ] A test exists for the marked router's headers/body and for every endpoint that remains fabricated-but-served.

---

## Appendix A: audit commands and raw results

```
grep -rn 'Math.random' backend/src --include=*.ts | grep -v __tests__
  controllers/userController.ts:100   (temp email, not market data)
  routes/marketIntelligence.routes.ts:260-262   (ROI, cashFlow, appreciation)
  (no other call site)

grep -rn 'prisma.marketData' backend/src
  (no matches)

grep -rn 'dataProvenance|X-Data-Provenance' dashboard/src propertyapp/src
  (no matches)

grep -rn 'api.zillow.com|api.apartments.com' backend/src
  services/zillow.service.ts:28   https://api.zillow.com/v1/property/${rentalId}/comps
  services/zillowService.ts:4     https://api.zillow.com/v1
  services/apartmentsComService.ts:7  https://api.apartments.com/v1
```

## Appendix B: files read for this audit

Backend: `src/routes/ai.routes.ts`, `src/routes/marketIntelligence.routes.ts`, `src/routes/marketData.routes.ts`, `src/routes/pricing.routes.ts`, `src/routes/publishing.routes.ts`, `src/routes/index.ts`, `src/controllers/pricing.controller.ts`, `src/controllers/marketData.controller.ts`, `src/controllers/aiController.ts`, `src/controllers/modelPerformance.controller.ts`, `src/controllers/notificationController.ts`, `src/services/pricing.service.ts`, `src/services/predictiveAnalytics.service.ts`, `src/services/marketData.service.ts`, `src/services/zillow.service.ts`, `src/services/zillowService.ts`, `src/services/apartmentsComService.ts`, `src/services/publishing.service.ts`, `src/services/publishingService.ts`, `src/predictive-analytics/api-simple.py`, `api.py`, `anomaly_detection.py`, `tenant_behavior.py`, `prisma/schema.prisma` (MarketData only), `prisma/seed.ts` (market data block), `prisma/seed/data/marketData.ts`, `prisma/seed-enhanced.ts` (market data block), `src/config/config.ts`, `backend/.env.example`, `backend/.env` (key names only).

Dashboard: `src/pages/MarketIntelligenceScreen.tsx`, `src/pages/AIInsightsDashboard.tsx`, `src/hooks/useMarketIntelligence.ts`, `src/services/marketIntelligenceService.ts`, `src/services/apiService.ts`, `src/services/aiInsightsService.ts`, `src/services/mockMarketIntelligenceService.ts`, `src/services/marketDataService.ts`, `src/components/market-intelligence/*`, `src/components/AutomatedAlertsSystem.tsx`, `src/design-system/components/ai/AIGeneratedContent.tsx`, `src/design-system/components/ai/ConfidenceIndicator.tsx`, `src/types/ai.ts`, `src/types/market-intelligence.ts`, `src/App.tsx`.

Working-tree additions inspected but not authored by this audit: `backend/src/__tests__/market-intelligence-provenance.test.ts`, `backend/src/services/marketAnalysis.service.ts`, `backend/src/routes/ai.routes.ts` (market-analysis route), `dashboard/src/pages/Compliance/MarketAnalysisPanel.tsx`, `dashboard/src/services/marketAnalysisService.ts`, `docs/MARKET_ANALYSIS.md`.

## Appendix C: contract deviations and bugs found in files this audit did not edit

- `MarketSummaryCard` receives `confidence` as an object from `/api/ai/summary` and passes it where a `number` is required; this is a live 200-with-broken-render, not a 500 (D4).
- `AutomatedAlertsSystem` calls `/api/ai/alerts/settings` and `/api/ai/alerts/:id/action`; neither route exists (A9).
- `dashboard/src/services/marketDataService.ts` targets `/analytics/*`, which is not mounted; the pricing-recommendation feature is unreachable from the UI, so the fabricated `/api/pricing/recommend-price` currently has no UI blast radius (C1).
- `marketIntelligence.routes.ts` docstring and the MarketIntelligenceScreen banner both name the wrong consumer (D5). The router is not what the screen reads.
- `.env.example` ships no `ZILLOW_API_KEY`, `APARTMENTS_COM_API_KEY`, or `PREDICTION_API_URL`; a fresh clone exercises the failure paths by default.
