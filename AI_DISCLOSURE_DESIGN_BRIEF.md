# Design Brief: Phase 1 Item 1 — Compliance Guardrail Layer v1, AI Disclosure Component

**Repo:** PropertyAI monorepo, /Users/bujin/Documents/Projects/PropertyAI
**Backend:** Express + TypeScript + Prisma + PostgreSQL
**Status:** Research / design only — no code written, no files modified
**Author:** delegated subagent phase1-ai-disclosure-research
**Parent agent:** lead


## 1. Purpose and Scope

This brief covers Phase 1, item 1 — Compliance Guardrail Layer v1, specifically the AI Disclosure sub-component. It is an additive design: no existing models, routes, or services are modified or removed. All recommendations are new schema models, new middleware/controller patterns, and new API endpoints that sit alongside the existing AI surface.

Per the implementation roadmap (IMPLEMENTATION_ROADMAP.md:275-282), Phase 1's first and highest-execution-risk item is:
> Compliance guardrail layer v1 (T2.4) — fair-housing/ADA scanning, AI disclosure, audit trail. The plan flags this as the single highest execution risk: SafeRent's $2.275M settlement and HUD's May 2024 guidance make intent irrelevant to disparate-impact liability.

This brief addresses AI disclosure only. Fair-housing/ADA scanning and the audit-trail wiring are noted where they touch disclosure, but are out of scope for detailed design here.


## 2. Where AI Is Used or Planned in the Platform

### 2.1 Currently implemented AI/ML features (evidence from source)

| Area | File(s) | Mechanism | Models / providers |
|------|---------|-----------|-------------------|
| General text generation | backend/src/services/ai.service.ts generateText() | Google Gemini gemini-pro | Google Gemini |
| Sentiment analysis | ai.service.ts analyzeSentiment() / tryAnalyzeSentiment() | Hugging Face distilbert-base-uncased-finetuned-sst-2-english, degrades to keyword count | Hugging Face |
| Entity extraction | ai.service.ts extractEntities() / tryExtractEntities() | HF dbmdz/bert-large-cased-finetuned-conll03-english, degrades to regex | Hugging Face |
| Summarization | ai.service.ts generateSummary() | Gemini gemini-pro | Google Gemini |
| Text classification | ai.service.ts classifyText() | Gemini gemini-pro | Google Gemini |
| Chat / conversational AI | ai.service.ts chat() | Gemini gemini-pro; persists to prisma.message | Google Gemini |
| Property description generation | ai.service.ts generatePropertyDescription(); aiController.ts generateDescription() | Gemini gemini-pro | Google Gemini |
| Lease summary | ai.service.ts generateLeaseSummary() | Gemini gemini-pro | Google Gemini |
| Translation | ai.service.ts translateText() | Gemini gemini-pro | Google Gemini |
| Keyword extraction | ai.service.ts extractKeywords() / tryExtractKeywords() | Gemini gemini-pro | Google Gemini |
| Maintenance request analysis (triage) | ai.service.ts tryAnalyzeMaintenanceRequest() | Gemini gemini-pro with JSON mode; degrades to keyword grep | Google Gemini |
| Image analysis | generativeAI.service.ts analyzeImage() | Gemini 2.5-pro multimodal | Google Gemini |
| AI orchestration / workflows | aiOrchestration.service.ts submitWorkflow() | Delegates to generativeAIService or riskAssessmentModelService | Internal |
| Tenant screening risk scoring | riskAssessment.service.ts assessRisk() / scoreApplication() | Rule-based (credit score, income, employment, criminal history) — not ML | Internal rules |
| Churn prediction | predictiveAnalytics.service.ts | Flask ML API api-simple.py on port 5001 (/predict/churn) | Python rule-based |
| Maintenance cost prediction | predictiveAnalytics.service.ts | Flask ML API (/predict/maintenance) | Python rule-based |
| AI usage logging | AIUsageLog Prisma model (backend/prisma/schema.prisma:21-33) | userId, toolName, input, output, cost, timestamp | Existing audit table |

Key observation: The platform already logs every AI call into AIUsageLog (see ai.routes.ts, which creates an aIUsageLog record on every /generate, /sentiment, /entities, /classify, /chat, /property-description, /maintenance-analysis, /lease-summary, /translate, /keywords call). This is the foundation the disclosure layer builds on — but AIUsageLog has no disclosure fields (no disclosureShown, disclosureAcknowledged, aiGenerated flag, modelVersion, provider). Those are what this design adds.

### 2.2 Planned AI features (from roadmap and feature plan)

| Planned feature | Roadmap ref | Status per roadmap | Status per positioning doc |
|-----------------|-------------|-------------------|---------------------------|
| Compliance guardrail layer v1 (fair-housing/ADA scanning, AI disclosure, audit trail) | T2.4 | Phase 1, item 1 — this design | Promoted to P0 internal |
| Grounded AI listing description + marketing content generator | T1.2 | Phase 1, #2 | Demoted (not the wedge; agent-side value off-ICP) |
| AI CMA + market-analysis summary | T1.4 | Phase 1, #3 | Dropped as core (agent-side; off-ICP) |
| AVM engine | T1.3 | Phase 2 | Dropped |
| Tenant screening with bias-audit hooks | T1.7 | Phase 2 | — |
| Maintenance triage | T1.8 | Phase 2 | Promoted to wedge #1 |
| Rent/accounting | T1.9 | Phase 2 | Promoted |

Implication for disclosure design: The disclosure component must be ready for T1.2 (listing/content generator) and T1.4 (AI CMA) if/when they ship, plus cover the already-live AI surfaces (listing descriptions, chat, sentiment, entity extraction, maintenance analysis, pricing via generatePrice in aiController.ts, risk screening).


## 3. AI Disclosure Obligations — When to Tell the User

The system must disclose that an output was AI-generated or AI-assisted whenever a consumer-facing decision, recommendation, or content item is produced wholly or partly by an AI model. Based on the live and planned AI surfaces:

| Output surface | AI involvement | Disclosure required? | Rationale |
|----------------|---------------|---------------------|-----------|
| Listing / property description generation | AI writes the full description | Yes | Consumer-facing marketing content; risk of misleading or fair-housing-problematic language |
| Marketing content (social, email, ads) — T1.2 planned | AI drafts copy | Yes | Same as above |
| AI CMA / market summary — T1.4 planned | AI generates valuation/comps | Yes | Financial decision output; accuracy and model provenance matter |
| Tenant screening / risk recommendation | AI-assisted scoring (currently rule-based, planned ML with bias-audit hooks T1.7) | Yes | Adverse-action-adjacent; FCRA/fair-housing sensitivity |
| Pricing / rent recommendation (generatePrice in aiController.ts) | AI suggests rent | Yes | Pricing decision affecting tenants and owners |
| Chatbot / conversational AI responses | AI generates replies | Yes | User may believe they are speaking to a human |
| Sentiment / entity extraction on user content | AI analyzes tenant/owner messages | Recommended (light) | Best-effort enrichment; low risk but transparency is good practice |
| Maintenance triage urgency/category | AI classifies urgency and cost | Yes | Operational decision affecting vendor dispatch and cost |

Disclosure standard (v1): A short, visible notice stating that the content/decision was generated or assisted by AI, naming the model/provider where practical, with a link to more detail and (for consequential outputs) an option to request human review.


## 4. Recommended Prisma Models (Additive)

All models below are additive — no existing model is altered. They reference existing tables by id where needed.

### 4.1 AIDisclosure — one record per AI-generated/assisted output shown to a user

enum AIOutputType {
  LISTING_DESCRIPTION
  MARKETING_CONTENT
  CMA_MARKET_SUMMARY
  PRICING_RECOMMENDATION
  SCREENING_RECOMMENDATION
  CHAT_RESPONSE
  MAINTENANCE_TRIAGE
  SENTIMENT_ANALYSIS
  ENTITY_EXTRACTION
  LEASE_SUMMARY
  TRANSLATION
  OTHER
}

enum AIProvider {
  GOOGLE_GEMINI
  HUGGINGFACE
  INTERNAL_RULES
  PYTHON_ML_API
  OTHER
}

model AIDisclosure {
  id                String        @id @default(cuid())
  outputType        AIOutputType
  provider          AIProvider
  modelName         String
  modelVersion      String?
  promptHash        String?
  inputSummary      String?
  outputId          String
  outputEntityType  String
  shownToUserId     String?
  disclosureShown   Boolean       @default(false)
  disclosureShownAt DateTime?
  acknowledgmentRequired Boolean  @default(false)
  acknowledgedAt    DateTime?
  acknowledgedById  String?
  createdAt         DateTime      @default(now())

  @@index([outputType])
  @@index([provider])
  @@index([shownToUserId])
  @@index([disclosureShown])
  @@index([createdAt])
  @@index([outputEntityType, outputId])
}

Notes:
- outputId + outputEntityType form a soft pointer to the produced content (no hard FK, since outputs live in many tables).
- promptHash lets auditors reproduce what was sent to the model without storing full PII (inputs can be redacted/truncated in inputSummary).
- acknowledgmentRequired distinguishes consequential outputs (screening, pricing, CMA) from low-risk ones (sentiment, keyword extraction).

### 4.2 AIInteractionLog — per-interaction trace (supplements existing AIUsageLog)

The existing AIUsageLog (schema.prisma:21) already logs userId, toolName, input, output, cost, timestamp. AIInteractionLog adds disclosure-specific and trace-specific fields:

model AIInteractionLog {
  id               String   @id @default(cuid())
  disclosureId     String?
  userId           String?
  toolName         String
  provider         AIProvider
  modelName        String
  inputTokens      Int?
  outputTokens     Int?
  latencyMs        Int?
  wasFallback      Boolean  @default(false)
  disclosureShown  Boolean  @default(false)
  createdAt        DateTime @default(now())

  @@index([disclosureId])
  @@index([userId])
  @@index([toolName])
  @@index([createdAt])
  @@index([wasFallback])
}

Relationship to AIUsageLog: AIInteractionLog is not a replacement for AIUsageLog; it is a companion table that adds disclosure and trace fields. AIUsageLog remains the billing/usage record; AIInteractionLog is the disclosure/audit record. The two are correlated via toolName + createdAt (or via disclosureId → AIDisclosure → back-reference).

### 4.3 Additive relations to existing models

model User {
  // ... existing fields unchanged ...
  AIDisclosuresShown   AIDisclosure[]   @relation("AIDisclosureShownTo")
  AIInteractions       AIInteractionLog[]
  AIDisclosuresAcknowledged AIDisclosure[] @relation("AIDisclosureAcknowledgedBy")
}

No changes to Lease, Rental, Transaction, Message, or any other existing model.


## 5. Recommended Middleware / Controller Pattern

### 5.1 AI Disclosure Banner Middleware

A new middleware, aiDisclosureMiddleware, runs after AI-producing route handlers (or is invoked explicitly within them). Its responsibilities:

1. Attach a disclosure header to AI-generated responses: X-AI-Disclosure: true plus X-AI-Model: <provider>/<model>, X-AI-Disclosure-Id: <aiDisclosure.id>.
2. Attach a disclosure banner payload to the JSON body: an aiDisclosure field containing { required, shown, id, model, provider, acknowledgmentRequired, acknowledgmentUrl }.
3. Create the AIDisclosure record (and AIInteractionLog) at response time.
4. Gate acknowledgment: for acknowledgmentRequired outputs, the frontend must POST an acknowledgment before the user can act on the output (e.g., publish a listing, accept a pricing recommendation, submit a screening decision).

Conceptual middleware shape — not implementation:

aiDisclosureMiddleware(req, res, next) {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (req.aiDisclosureContext) {
      const disclosure = await aiDisclosureService.createRecord(req.aiDisclosureContext);
      body.aiDisclosure = {
        required: disclosure.acknowledgmentRequired,
        shown: disclosure.disclosureShown,
        id: disclosure.id,
        model: disclosure.modelName,
        provider: disclosure.provider,
      };
      res.set('X-AI-Disclosure', 'true');
      res.set('X-AI-Model', `${disclosure.provider}/${disclosure.modelName}`);
      res.set('X-AI-Disclosure-Id', disclosure.id);
    }
    return originalJson(body);
  };
  next();
}

### 5.2 Disclosure Acknowledgment Endpoint

A POST /api/ai/disclosures/:id/acknowledge endpoint records that the user has seen and acknowledged the AI disclosure. It updates AIDisclosure.acknowledgedAt and acknowledgedById. Frontends must call this before allowing the user to publish/act on consequential AI outputs.

### 5.3 Human Review Override

For consequential outputs (screening, pricing, CMA), the disclosure banner includes a Request human review action that creates a follow-up task and logs an AuditEntry with complianceType appropriate to fair-housing screening.


## 6. Integration with the Audit Trail

Every AI decision must be logged to the audit trail. The platform already has two audit services:

- backend/src/services/audit.service.ts — AuditService.logEvent() / createAuditLog(); writes to prisma.auditEntry with entityType, entityId, action, details, complianceType, severity, ipAddress, userAgent, sessionId.
- backend/src/services/enhancedAuditService.ts — EnhancedAuditService.logEvent() with suspicious-activity detection and compliance reporting (GDPR/CCPA/SOX).

Integration pattern:

1. When an AI output is produced, the handler calls auditService.logComplianceAction() (or createAuditLog) with:
   - entityType: AI_OUTPUT (or the specific output type)
   - entityId: <AIDisclosure.id>
   - action: AI_GENERATION or AI_DISCLOSURE_SHOWN / AI_DISCLOSURE_ACKNOWLEDGED
   - complianceType: <existing ComplianceType> (reuse an existing value or add AI_DISCLOSURE)
   - details: { model, provider, outputType, disclosureId, inputHash }

2. The AIDisclosure record and the AuditEntry are written in the same logical transaction (or sequentially with the audit write as best-effort, since audit must never block the AI response).

3. Auditors can reconstruct: what input went to the model (via promptHash / inputSummary on AIDisclosure, correlated to AIUsageLog.input), what model produced it, what output was shown, whether disclosure was shown, whether the user acknowledged, and who performed the action.


## 7. Recommended API Endpoints

All new endpoints are additive, mounted under /api/ai/ (following the existing ai.routes.ts pattern) and guarded by authenticateToken / requireAuth.

| Endpoint | Method | Purpose | Auth |
|----------|--------|---------|------|
| /api/ai/disclosures | GET | List AI disclosures for the current user (with filters: outputType, shown/acknowledged, date range) | Yes |
| /api/ai/disclosures/:id | GET | Get a single disclosure record (input summary, model, provider, shown/acknowledged status) | Yes |
| /api/ai/disclosures/:id/acknowledge | POST | Record user acknowledgment of an AI disclosure | Yes |
| /api/ai/disclosures/banner | GET | Return the disclosure banner config for a given output context (frontend consumes this to render the banner) | Yes |
| /api/ai/interactions | GET | List AI interaction logs (trace-level: latency, fallback flag, tokens) — for admin/auditor use | Yes (admin/property manager roles) |
| /api/ai/disclosures/audit-trail | GET | Cross-reference AI disclosures with audit entries — unified view of AI decision + audit log | Yes (admin/auditor roles) |

### Response shape example (disclosure in body)

{
  "success": true,
  "data": { ... },
  "aiDisclosure": {
    "required": true,
    "shown": true,
    "id": "discl_abc123",
    "model": "gemini-pro",
    "provider": "google_gemini",
    "acknowledgmentRequired": true,
    "acknowledgmentUrl": "/api/ai/disclosures/discl_abc123/acknowledge"
  }
}

### Header example

X-AI-Disclosure: true
X-AI-Model: google_gemini/gemini-pro
X-AI-Disclosure-Id: discl_abc123


## 8. Regulatory Caveats — Counsel to Confirm

The following are flagged as legal-review items, not engineering assertions. Per the hard-gaps plan's convention (propertyai-hard-gaps-engineering-plan-2026-09-17.md), regulatory values are configuration data to be filled by counsel, not asserted from memory.

| Regulation / authority | Obligation relevant to AI disclosure | Counsel-to-confirm items |
|------------------------|--------------------------------------|--------------------------|
| EU AI Act (Transparency obligations, Art. 50) | Providers of AI systems that generate content must disclose that output was AI-generated; deployers must inform users they are interacting with an AI system (chatbots). | Which PropertyAI outputs fall under AI-generated content vs AI-assisted; whether the EU AI Act applies to the firm's deployment jurisdictions; exact wording and placement of disclosure notices. |
| State AI disclosure laws (e.g., CA, IL, CO, NY AI/bias laws) | Some states require disclosure when AI is used in employment, housing, or consequential decisions. | Which states the firm operates in; whether tenant screening and pricing recommendations are consequential decisions under each state's law; required disclosure content and timing. |
| FCRA (Fair Credit Reporting Act) | If AI is used in tenant screening, adverse-action notices and disclosure of the scoring factors may be required. | Whether riskAssessment screening outputs constitute a consumer report; adverse-action notice workflow; disclosure of factors behind a denial. |
| Fair Housing Act / HUD guidance (May 2024) | Disparate-impact liability applies regardless of intent; AI used in screening/advertising must be auditable. | Whether listing-description AI and screening AI need bias-audit logging; documentation standards for defending disparate-impact claims. |
| State security-deposit / trust accounting | Not AI-specific, but the trust-accounting gap (#1 in the hard-gaps plan) overlaps with AI if AI is used to compute deposits or fees. | N/A for disclosure, but noted because Phase 1 pairs disclosure with trust accounting. |

Specific open questions for counsel:
1. Does the EU AI Act transparency obligation apply to PropertyAI's chatbot and listing generator in the jurisdictions where the firm operates?
2. What exact disclosure text is required for AI-generated listing descriptions vs. AI-assisted screening recommendations?
3. Is tenant-risk scoring under FCRA, and what adverse-action disclosure is required when AI contributes to a denial?
4. Must the disclosure be shown before or after the user views the output (pre-view vs. post-view notice)?
5. What retention period applies to AIDisclosure / AIInteractionLog records for fair-housing defense?


## 9. Open Questions (Product / Engineering)

1. T1.2 and T1.4 status: The positioning doc demotes T1.2 and drops T1.4 as core. Confirm whether disclosure should still be built to support them if they ship later, or scoped only to currently-live AI surfaces.
2. Existing AIUsageLog vs new AIInteractionLog: Should AIInteractionLog eventually merge into AIUsageLog (add disclosure columns to the existing table), or stay separate? Separate keeps the change additive and zero-risk to existing usage stats.
3. Disclosure UI: Does the dashboard (dashboard/src/) and property app (propertyapp/src/) have a pattern for rendering disclosure banners? If not, v1 can ship with the banner payload in the API response and let frontends render it simply.
4. Acknowledgment enforcement: Should the backend enforce that acknowledgment happened before acting on an output (e.g., reject publishing a listing whose disclosure wasn't acknowledged)? v1 recommendation: log but do not hard-block; enforce at the UI layer, with a future hard-block option.
5. PII in logs: AIUsageLog.input and AIInteractionLog may contain user PII. Confirm redaction/truncation strategy (already partially handled: ai.routes.ts truncates leaseText to 1000 chars for AIUsageLog).


## 10. Evidence Index (files read)

| File | Relevance |
|------|-----------|
| backend/prisma/schema.prisma:21-33 | Existing AIUsageLog model — foundation for disclosure logging |
| backend/src/services/ai.service.ts | All live AI functions (generation, sentiment, entities, summary, classify, chat, property description, lease summary, translation, keywords, maintenance analysis) |
| backend/src/routes/ai.routes.ts | All live AI REST endpoints; each creates an AIUsageLog record; shows the pattern to extend |
| backend/src/services/generativeAI.service.ts | Gemini 2.5 Pro text + image analysis service |
| backend/src/services/aiOrchestration.service.ts | Workflow orchestration including risk assessment |
| backend/src/services/predictiveAnalytics.service.ts | Python ML API client (churn, maintenance predictions on :5001) |
| backend/src/services/riskAssessment.service.ts | Rule-based tenant screening risk scoring |
| backend/src/controllers/aiController.ts | Additional AI controllers: generateDescription, assessRisk, sentiment, translate, generatePrice, analyzeImage |
| backend/src/services/audit.service.ts | AuditService — existing audit logging to auditEntry |
| backend/src/services/enhancedAuditService.ts | EnhancedAuditService — compliance reporting (GDPR/CCPA/SOX) |
| backend/src/app.ts | Middleware mounting order and pattern (fail-closed auth, route mounts) |
| IMPLEMENTATION_ROADMAP.md:275-282 | Phase 1 item 1 = Compliance guardrail layer v1 (T2.4) |
| deliverables/software-company/propertyai-hard-gaps-engineering-plan-2026-09-17.md | Regulatory-values-as-config convention; additive-migration pattern; SafeRent/HUD risk context |
| deliverables/software-company/propertyai-feature-plan-2026-09-10.md:106-108,158-160,201 | T1.2 (listing/content generator), T1.4 (AI CMA) descriptions and priority |
| deliverables/software-company/propertyai-positioning-2026-09-17.md:117,147,152 | T1.2 demoted, T1.4 dropped as core; T1.3/T1.4 agent-side off-ICP |


## 11. Recommendation Summary

1. Add two additive Prisma models: AIDisclosure (per-output disclosure record) and AIInteractionLog (per-interaction trace), leaving AIUsageLog untouched.
2. Add an aiDisclosureMiddleware that attaches X-AI-Disclosure headers and an aiDisclosure body field to AI-generated responses, and creates the AIDisclosure + AIInteractionLog records.
3. Add POST /api/ai/disclosures/:id/acknowledge for user acknowledgment tracking, plus GET /api/ai/disclosures for listing disclosures.
4. Wire every AI generation to auditService.logComplianceAction so each AI decision has an audit trail entry linked to the disclosure record.
5. Flag all regulatory items (EU AI Act, state AI laws, FCRA, Fair Housing/HUD) as counsel-to-confirm before setting disclosure text, thresholds, and retention.
6. Scope v1 to currently-live AI surfaces (listing descriptions, chat, sentiment, entities, maintenance triage, pricing, screening) with the model ready for T1.2/T1.4 if they ship.


End of brief. No files were read for modification; the working tree remains clean.
