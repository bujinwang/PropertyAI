import { Router, Request, Response } from 'express';
import { AIOutputType, AIProvider, AuditSeverity, User, Prisma } from '@prisma/client';
import { aiService } from '../services/ai.service';
import { authenticateToken } from '../middleware/auth';
import { aiDisclosureMiddleware, setAIDisclosureMetadata } from '../middleware/aiDisclosure.middleware';
import { body, query } from 'express-validator';
import { validateRequest } from '../middleware/validation';
import { MAX_BILLED_TEXT_CHARS } from '../middleware/billedEndpointGuards';
import { prisma } from '../config/database';
import { getInsights, getDashboardSummary, getInsightCategories, regenerateInsight } from '../controllers/aiController';
import { requireRentalAccess, rentalIdFromParams } from '../middleware/complianceAccess';
import {
  LISTING_LENGTHS,
  LISTING_TONES,
  ListingGenerationNotFoundError,
  ListingGenerationRejectedError,
  ListingLength,
  ListingTone,
  listingGenerationService,
  writeListingGenerationAudit,
} from '../services/listingGeneration.service';
import {
  InsufficientComparablesError,
  MarketAnalysisNotFoundError,
  marketAnalysisService,
  writeMarketAnalysisAudit,
} from '../services/marketAnalysis.service';
import { virtualStagingController } from '../controllers/virtualStaging.controller';
import { photoFactService, PhotoFactError } from '../services/photoFact.service';


const router = Router();

// Every response from this router flows through the disclosure wrapper, which
// appends `aiDisclosure` and the X-AI-* headers ONLY when a handler has stamped
// metadata. The plain list/stats/mock endpoints below deliberately never do.
router.use(aiDisclosureMiddleware);

/**
 * Stamp AI-disclosure metadata for a response that actually carries AI output.
 *
 * Deliberately called on the success path instead of being mounted per-route:
 * route-level metadata would also mint a disclosure row (and X-AI-* headers)
 * for 4xx/5xx bodies, which contain no model output at all. A failed generation
 * is already recorded by the AIUsageLog write in the failure path, if any.
 */
const stampAIDisclosure = (
  req: Request,
  res: Response,
  metadata: Parameters<typeof setAIDisclosureMetadata>[0]
): void => {
  // The surface is the only usage fact this helper can know for certain. Without
  // it the ledger's interaction rows would carry a placeholder tool name and zero
  // tokens, which reads as evidence while being unjoinable to AIUsageLog.
  const toolName = metadata.toolName ?? req.path.replace(/^\/+/, '') ?? 'ai';
  setAIDisclosureMetadata({ ...metadata, toolName })(req, res, () => undefined);
};

// Generate text
router.post('/generate', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('context').optional().isString().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('language').optional().isString(),
  body('maxLength').optional().isInt({ min: 1, max: 4000 }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text, context, language, maxLength } = req.body;
    
    const result = await aiService.generateText({
      text,
      context,
      language,
      maxLength,
    });

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'text_generation',
        input: text,
        output: result.text,
        // metadata: result.metadata, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.TEXT_GENERATION,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'GeneratedText',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error generating text:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate text',
    });
  }
});

// Analyze sentiment
router.post('/sentiment', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text } = req.body;
    
    const result = await aiService.tryAnalyzeSentiment(text);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'sentiment_analysis',
        input: text,
        output: JSON.stringify(result),
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.SENTIMENT_ANALYSIS,
      provider: AIProvider.HUGGINGFACE,
      modelName: 'distilbert-base-uncased-finetuned-sst-2-english',
      outputEntityType: 'SentimentAnalysis',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error analyzing sentiment:', error);
    // Do NOT echo `error.message`: the HF SDK embeds the upstream URL, and an
    // outage message can carry it. Detail stays in logs.
    res.status(502).json({
      success: false,
      error: 'Sentiment analysis is temporarily unavailable',
    });
  }
});

// Extract entities
router.post('/entities', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text } = req.body;
    
    const result = await aiService.tryExtractEntities(text);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'entity_extraction',
        input: text,
        output: JSON.stringify(result),
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.OTHER,
      provider: AIProvider.HUGGINGFACE,
      modelName: 'dbmdz/bert-large-cased-finetuned-conll03-english',
      outputEntityType: 'EntityExtraction',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error extracting entities:', error);
    res.status(502).json({
      success: false,
      error: 'Entity extraction is temporarily unavailable',
    });
  }
});

// Generate summary - replaced with mock implementation for frontend compatibility
router.get('/summary', async (req: Request, res: Response) => {
  try {
    // Mock AI summary matching AISummary interface
    const summary = {
      id: 'summary-1',
      title: 'Market Intelligence Summary',
      content: 'The rental market shows strong momentum with 4.2% quarter-over-quarter growth in rental rates. Key opportunities exist in emerging neighborhoods and property renovations.',
      confidence: { score: 89, level: 'high' },
      generatedAt: new Date().toISOString(),
      keyInsights: [
        'Rental rates have increased by 4.2% over the past quarter',
        'Occupancy rates remain stable at 92% across the market',
        'Demand for properties with remote work spaces is growing by 18%',
        'Northside district shows 12% rent growth potential'
      ],
      marketCondition: 'favorable',
      recommendations: [
        {
          id: 'rec-1',
          title: 'Optimize Rental Pricing',
          description: 'Consider rent increases of 3-5% for downtown properties',
          priority: 'high',
          confidence: { score: 85, level: 'high' },
          category: 'pricing',
          timeline: '1-3 months',
          expectedOutcome: '5-8% increase in rental income'
        },
        {
          id: 'rec-2',
          title: 'Kitchen Renovation Program',
          description: 'Implement kitchen renovations to justify higher rents',
          priority: 'medium',
          confidence: { score: 92, level: 'very_high' },
          category: 'investment',
          timeline: '3-6 months',
          expectedOutcome: '8-12% rent premium'
        }
      ],
      riskFactors: [
        'Potential interest rate increases could impact buyer demand',
        'New construction in nearby areas may increase supply'
      ],
      opportunities: [
        'Emerging neighborhoods showing strong growth potential',
        'EV charging stations can justify 5-8% rent premium',
        'Remote work trends favor properties with dedicated workspaces'
      ]
    };

    res.json(summary);
  } catch (error: any) {
    console.error('Error fetching AI summary:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch AI summary'
    });
  }
});

// Classify text
router.post('/classify', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('labels').isArray({ min: 1, max: 100 }).notEmpty(),
  body('labels.*').isString().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text, labels } = req.body;
    
    const result = await aiService.classifyText({
      text,
      labels,
    });

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'text_classification',
        input: text,
        output: result.text,
        // metadata: result.metadata, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.OTHER,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'TextClassification',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error classifying text:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to classify text',
    });
  }
});

// Chat with AI
router.post('/chat', authenticateToken, [
  body('message').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('conversationId').optional().isString(),
  body('context').optional().isObject().custom((v) =>
    JSON.stringify(v ?? {}).length <= MAX_BILLED_TEXT_CHARS
  ).withMessage(`context exceeds the maximum length of ${MAX_BILLED_TEXT_CHARS} characters`),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { message, conversationId, context } = req.body;
    
    const result = await aiService.chat({
      message,
      conversationId,
      context,
    });
    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'chat',
        input: message,
        output: JSON.stringify(result),
        // metadata: context, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.TEXT_GENERATION,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'ChatConversation',
      outputId: result.conversationId,
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error in chat:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to process chat',
    });
  }
});

// Generate property description
router.post('/property-description', authenticateToken, [
  body('type').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('bedrooms').isInt({ min: 0 }),
  body('bathrooms').isInt({ min: 0 }),
  body('location').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('amenities').isArray({ max: 100 }),
  body('amenities.*').isString().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('price').isFloat({ min: 0 }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const propertyData = req.body;
    
    const result = await aiService.generatePropertyDescription(propertyData);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'property_description',
        input: JSON.stringify(propertyData),
        output: result.text,
        // metadata: result.metadata, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.TEXT_GENERATION,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'PropertyDescription',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error generating property description:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate property description',
    });
  }
});

// Analyze maintenance request
router.post('/maintenance-analysis', authenticateToken, [
  body('title').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('description').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('category').optional().isString().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const maintenanceData = req.body;
    
    // The TRYING variant, not the degrading one. `analyzeMaintenanceRequest`
    // never throws: on a vendor outage it returns a keyword-grep verdict
    // (`EMERGENCY` / `2000` for any text containing "broken") which this handler
    // would report as `{ success: true }`. That is a fabricated analysis served
    // to a property manager as a model finding.
    const result = await aiService.tryAnalyzeMaintenanceRequest(maintenanceData);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'maintenance_analysis',
        input: JSON.stringify(maintenanceData),
        output: JSON.stringify(result),
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.OTHER,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'MaintenanceAnalysis',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error analyzing maintenance request:', error);
    // Do NOT echo `error.message`: the service propagates vendor errors that can
    // carry the upstream URL and API key, and it throws specific parse failures.
    // The caller gets a stable, non-diagnostic message; the detail stays in logs.
    res.status(502).json({
      success: false,
      error: 'Maintenance analysis is temporarily unavailable',
    });
  }
});

// Generate lease summary
router.post('/lease-summary', authenticateToken, [
  body('leaseText').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { leaseText } = req.body;
    
    const result = await aiService.generateLeaseSummary(leaseText);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'lease_summary',
        input: leaseText.substring(0, 1000), // Truncate for storage
        output: result.text,
        // metadata: result.metadata, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.TEXT_GENERATION,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'LeaseSummary',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error generating lease summary:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate lease summary',
    });
  }
});

// Translate text
router.post('/translate', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('targetLanguage').isString().notEmpty(),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text, targetLanguage } = req.body;
    
    const result = await aiService.translateText(text, targetLanguage);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'translation',
        input: text,
        output: result.text,
        // metadata: result.metadata, // Removed as it's not in schema
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.TEXT_GENERATION,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'Translation',
    });
    res.json({
      success: true,
      data: result,
    });
  } catch (error: any) {
    console.error('Error translating text:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to translate text',
    });
  }
});

// Extract keywords
router.post('/keywords', authenticateToken, [
  body('text').isString().notEmpty().isLength({ max: MAX_BILLED_TEXT_CHARS }),
  body('maxKeywords').optional().isInt({ min: 1, max: 50 }),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { text, maxKeywords } = req.body;
    
    const keywords = await aiService.tryExtractKeywords(text, maxKeywords);

    // Log the request
    await prisma.aIUsageLog.create({
      data: {
        userId: (req.user as User)!.id,
        toolName: 'keyword_extraction',
        input: text,
        output: JSON.stringify(keywords),
      },
    });

    stampAIDisclosure(req, res, {
      outputType: AIOutputType.OTHER,
      provider: AIProvider.GOOGLE,
      modelName: 'gemini-pro',
      outputEntityType: 'KeywordExtraction',
    });
    res.json({
      success: true,
      data: { keywords },
    });
  } catch (error: any) {
    console.error('Error extracting keywords:', error);
    res.status(502).json({
      success: false,
      error: 'Keyword extraction is temporarily unavailable',
    });
  }
});

// Get AI usage statistics
router.get('/usage-stats', authenticateToken, [
  query('startDate').optional().isISO8601().toDate(),
  query('endDate').optional().isISO8601().toDate(),
  query('type').optional().isString(),
  validateRequest,
], async (req: Request, res: Response) => {
  try {
    const { startDate, endDate, type } = req.query;
    const userId = (req.user as User)!.id;

    // Typed as Prisma.AIUsageLogWhereInput, NOT `any`. An `any` here is a hole
    // that survives deleting the `(prisma as any)` cast on the call: a phantom
    // key inside an `any`-typed object still compiles, because the object is
    // never checked against the model. Verified by planting `bogusColumn: 1`
    // here -- under `any` tsc stayed silent; under this type it is an error.
    const where: Prisma.AIUsageLogWhereInput = {
      userId,
      // `AIUsageLog` has `toolName`, NOT `feature`. The `(prisma as any)` cast
      // that used to wrap this call hid the mismatch from `tsc`, so every
      // request threw PrismaClientValidationError ("Unknown argument `feature`")
      // -- the endpoint had never worked.
      ...(type && { toolName: type as string }),
      ...(startDate && endDate && {
        timestamp: {
          gte: new Date(startDate as string),
          lte: new Date(endDate as string),
        },
      }),
    };

    const [usage, total] = await Promise.all([
      prisma.aIUsageLog.findMany({
        where,
        // `timestamp`, NOT `createdAt` — the model has no `createdAt`. This was
        // UNCONDITIONAL, so even a bare request failed validation before reading
        // a single row.
        orderBy: { timestamp: 'desc' },
        take: 100,
      }),
      prisma.aIUsageLog.count({ where }),
    ]);

    res.json({
      success: true,
      data: {
        usage,
        total,
      },
    });
  } catch (error: any) {
    console.error('Error getting usage stats:', error);
    // Do NOT echo `error.message`: Prisma's validation message names the model,
    // the unknown argument AND every field it would have accepted
    // ("Unknown argument `createdAt`. Available options are ..."). Returning it
    // hands any authenticated caller the ORM's internal schema shape.
    res.status(500).json({
      success: false,
      error: 'Failed to get usage stats',
    });
  }
});

// AI Insights Dashboard
router.get('/insights', async (req: Request, res: Response) => {
  try {
    const {
      timeRange = '30d',
      searchQuery = '',
      sortBy = 'priority',
      sortOrder = 'desc'
    } = req.query;

    // Generate mock insights based on query parameters
    const mockInsights = [
      {
        id: 'insight-1',
        title: 'Rent Price Optimization',
        description: 'AI suggests increasing rent by 5% for properties in downtown area due to high demand.',
        category: 'financial',
        priority: 'high',
        confidence: 0.92,
        impact: 0.85,
        recommendations: [
          {
            id: 'rec-1',
            title: 'Implement rent increase',
            description: 'Gradually increase rent by 5% over the next quarter',
            priority: 'high',
            actions: [
              {
                id: 'action-1',
                description: 'Notify tenants of upcoming rent adjustment',
                completed: false,
                dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days from now
              }
            ]
          }
        ],
        timestamp: new Date().toISOString(),
        trend: 'up'
      },
      {
        id: 'insight-2',
        title: 'Maintenance Response Time Improvement',
        description: 'Average maintenance response time has increased by 15% this month.',
        category: 'operational',
        priority: 'medium',
        confidence: 0.78,
        impact: 0.65,
        recommendations: [
          {
            id: 'rec-2',
            title: 'Optimize maintenance scheduling',
            description: 'Implement automated scheduling for routine maintenance',
            priority: 'medium',
            actions: [
              {
                id: 'action-2',
                description: 'Review current maintenance workflow',
                completed: false
              }
            ]
          }
        ],
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), // 2 days ago
        trend: 'down'
      },
      {
        id: 'insight-3',
        title: 'Tenant Satisfaction Score Decline',
        description: 'Tenant satisfaction scores have dropped by 8% in the last month.',
        category: 'tenant_satisfaction',
        priority: 'critical',
        confidence: 0.89,
        impact: 0.75,
        recommendations: [
          {
            id: 'rec-3',
            title: 'Launch tenant feedback survey',
            description: 'Conduct comprehensive survey to identify pain points',
            priority: 'critical',
            actions: [
              {
                id: 'action-3',
                description: 'Design and distribute feedback survey',
                completed: false,
                dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) // 7 days from now
              }
            ]
          }
        ],
        timestamp: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(), // 1 day ago
        trend: 'down'
      }
    ];

    // Filter insights based on search query
    let filteredInsights = mockInsights;
    if (searchQuery) {
      const query = searchQuery.toString().toLowerCase();
      filteredInsights = mockInsights.filter(insight =>
        insight.title.toLowerCase().includes(query) ||
        insight.description.toLowerCase().includes(query) ||
        insight.category.toLowerCase().includes(query)
      );
    }

    // Sort insights
    filteredInsights.sort((a, b) => {
      let aValue: any, bValue: any;
      const priorityOrder = { critical: 4, high: 3, medium: 2, low: 1 };

      switch (sortBy) {
        case 'priority':
          aValue = priorityOrder[a.priority as keyof typeof priorityOrder];
          bValue = priorityOrder[b.priority as keyof typeof priorityOrder];
          break;
        case 'confidence':
          aValue = a.confidence;
          bValue = b.confidence;
          break;
        case 'impact':
          aValue = a.impact;
          bValue = b.impact;
          break;
        case 'timestamp':
          aValue = new Date(a.timestamp).getTime();
          bValue = new Date(b.timestamp).getTime();
          break;
        default:
          aValue = a.priority;
          bValue = b.priority;
      }

      if (sortOrder === 'desc') {
        return bValue > aValue ? 1 : bValue < aValue ? -1 : 0;
      } else {
        return aValue > bValue ? 1 : aValue < bValue ? -1 : 0;
      }
    });

    // Return the correct response structure for the frontend
    const response = {
      data: filteredInsights,
      status: 'success'
    };

    res.json(response);
  } catch (error: any) {
    console.error('Error fetching insights:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch insights'
    });
  }
});

router.get('/insights/summary', getDashboardSummary);
router.get('/insights/categories', getInsightCategories);
router.post('/insights/:insightId/regenerate', regenerateInsight);

// Market Intelligence Endpoints (using /ai base path as per frontend)
router.get('/market-intelligence', authenticateToken, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: { message: 'Market intelligence overview data' } });
  } catch (error: any) {
    console.error('Error fetching market intelligence overview:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch market intelligence overview' });
  }
});

router.get('/market-intelligence/competitors', authenticateToken, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: { message: 'Competitor activity data' } });
  } catch (error: any) {
    console.error('Error fetching competitor activity:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch competitor activity' });
  }
});

router.get('/market-intelligence/opportunities', authenticateToken, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: { message: 'Market opportunities data' } });
  } catch (error: any) {
    console.error('Error fetching market opportunities:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch market opportunities' });
  }
});

router.get('/market-intelligence/trends', authenticateToken, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: { message: 'Market trends data' } });
  } catch (error: any) {
    console.error('Error fetching market trends:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch market trends' });
  }
});

router.get('/market-intelligence/forecasts', authenticateToken, async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: { message: 'Demand forecasts data' } });
  } catch (error: any) {
    console.error('Error fetching demand forecasts:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch demand forecasts' });
  }
});


// ---------------------------------------------------------------------------
// Grounded listing generation (Phase 1 T1.2)
// ---------------------------------------------------------------------------

/**
 * POST /api/ai/listings/:rentalId/generate
 *
 * The facts in the prompt come from the Rental row (and its Appliances), never
 * from the request body: a caller-supplied bedrooms/rent/amenities is ignored,
 * not merged. The generated copy is verified against those same facts (plus the
 * fair-housing rule set) and, if it fails, repaired once and verified again. A
 * draft that still fails is returned as a 422 WITHOUT the text, so ungrounded
 * or discriminatory copy cannot be pasted into a live listing.
 *
 * The 422 body carries only violation metadata (code/severity/excerpt/rationale)
 * and the attempt count; the draft itself is never serialised.
 *
 * Tenancy is resolved from the path ONLY: the handler loads the rental named in
 * the path, so a body-supplied rentalId must never be allowed to satisfy the
 * access check for a different row.
 */
router.post(
  '/listings/:rentalId/generate',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  async (req: Request, res: Response) => {
    const rentalId = req.params.rentalId;
    const userId = (req.user as User)?.id;

    const tone = req.body?.tone;
    const length = req.body?.length;

    if (tone !== undefined && !LISTING_TONES.includes(tone as ListingTone)) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'tone must be one of ' + LISTING_TONES.join(', '),
        },
      });
      return;
    }

    if (length !== undefined && !LISTING_LENGTHS.includes(length as ListingLength)) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'length must be one of ' + LISTING_LENGTHS.join(', '),
        },
      });
      return;
    }

    const ipAddress = req.ip || req.socket?.remoteAddress;
    const userAgent = req.headers['user-agent'];

    try {
      const result = await listingGenerationService.generate({
        rentalId,
        tone: tone as ListingTone | undefined,
        length: length as ListingLength | undefined,
      });

      // Same ledger row the other generating handlers write. Only the accepted
      // copy is stored; a rejected draft persists no text anywhere.
      await prisma.aIUsageLog.create({
        data: {
          userId,
          toolName: 'listing_generation',
          input: JSON.stringify({ rentalId, tone, length }),
          output: result.text,
        },
      });

      await writeListingGenerationAudit({
        rentalId,
        userId,
        ipAddress,
        userAgent,
        passed: true,
        attempts: result.grounding.attempts,
        violations: [],
      });

      stampAIDisclosure(req, res, {
        outputType: AIOutputType.TEXT_GENERATION,
        provider: AIProvider.GOOGLE,
        modelName: 'gemini-pro',
        outputEntityType: 'RentalListing',
        outputId: rentalId,
        toolName: 'listing-generation',
      });

      res.json({ success: true, data: result });
    } catch (error) {
      if (error instanceof ListingGenerationRejectedError) {
        await writeListingGenerationAudit({
          rentalId,
          userId,
          ipAddress,
          userAgent,
          passed: false,
          attempts: error.attempts,
          violations: error.violations,
        });

        res.status(422).json({
          success: false,
          error: {
            code: error.code,
            message: error.message,
            violations: error.violations.map((violation) => ({
              code: violation.code,
              severity: violation.severity,
              excerpt: violation.excerpt,
              rationale: violation.rationale,
            })),
            attempts: error.attempts,
          },
        });
        return;
      }

      if (error instanceof ListingGenerationNotFoundError) {
        res.status(404).json({
          success: false,
          error: { code: 'RENTAL_NOT_FOUND', message: 'Rental not found' },
        });
        return;
      }

      // Provider outage (or any other generation failure): the raw message may
      // contain prompt text or upstream detail, so it is logged server-side and
      // never echoed to the caller.
      console.error('Error generating grounded listing:', error);
      res.status(502).json({
        success: false,
        error: {
          code: 'PROVIDER_UNAVAILABLE',
          message: 'Listing generation is unavailable right now.',
        },
      });
    }
  }
);

// ---------------------------------------------------------------------------
// Comparable Market Analysis (Phase 1 T1.4)
// ---------------------------------------------------------------------------

/**
 * POST /api/ai/listings/:rentalId/market-analysis
 *
 * Prices the unit from platform-observed rows only: active comparable listings
 * (asking) and leases signed in the last 24 months (achieved). There is no
 * external comps call, because the repo has no licensed comps feed and the two
 * "integrations" it used to advertise were not real APIs.
 *
 * Unlike the listing-generation route above, a failed summary does NOT fail the
 * request: the computed table is the product, the prose is decoration. A model
 * that invents a figure (or claims a trend / a fair-housing violation) yields
 * 200 with source DETERMINISTIC and a summary built from the statistics, and
 * the unverified text is discarded. Only the numbers are never withheld.
 *
 * Below three comparables in BOTH series there is no table worth standing
 * behind, so the route refuses with 409 and invents nothing.
 *
 * Tenancy comes from the path only (same resolver as the listing route): a
 * body-supplied rentalId is ignored and can never authorize a different path
 * rental.
 */
router.post(
  '/listings/:rentalId/market-analysis',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  async (req: Request, res: Response) => {
    // The body is deliberately ignored in its entirety: every input is the path
    // rental id plus the stored Rental row.
    const rentalId = req.params.rentalId;
    // authenticateToken guarantees a user; the id scopes the comps series to
    // this operator's own listings and leases.
    const userId = (req.user as User).id;
    const ipAddress = req.ip || req.socket?.remoteAddress;
    const rawUserAgent = req.headers['user-agent'];
    const userAgent = Array.isArray(rawUserAgent) ? rawUserAgent[0] : rawUserAgent;

    try {
      const { analysis, modelCalled } = await marketAnalysisService.analyze(rentalId, userId);

      // The ledger row and the AI-disclosure stamp are honest only when a model
      // call actually happened; a deterministic summary is not AI output.
      if (modelCalled) {
        // Metering is not part of the answer: a failed ledger write must not turn
        // a correct analysis into a 500.
        try {
          await prisma.aIUsageLog.create({
            data: {
              userId,
              toolName: 'market_analysis',
              input: JSON.stringify({
                rentalId,
                askingSampleSize: analysis.asking ? analysis.asking.sampleSize : 0,
                achievedSampleSize: analysis.achieved ? analysis.achieved.sampleSize : 0,
              }),
              output: analysis.summary.text,
            },
          });
        } catch (error) {
          console.error('Failed to write market-analysis usage log:', error);
        }
      }

      await writeMarketAnalysisAudit({
        rentalId,
        userId,
        ipAddress,
        userAgent,
        action: 'MARKET_ANALYSIS_GENERATED',
        severity: analysis.summary.source === 'MODEL' ? AuditSeverity.INFO : AuditSeverity.WARNING,
        details: {
          source: analysis.summary.source,
          askingSampleSize: analysis.asking ? analysis.asking.sampleSize : 0,
          achievedSampleSize: analysis.achieved ? analysis.achieved.sampleSize : 0,
          attempts: analysis.summary.grounding.attempts,
          violations: analysis.summary.grounding.violations.map((violation) => violation.code),
          filters: analysis.filters,
        },
      });

      if (analysis.summary.source === 'MODEL') {
        stampAIDisclosure(req, res, {
          outputType: AIOutputType.TEXT_GENERATION,
          provider: AIProvider.GOOGLE,
          modelName: 'gemini-pro',
          outputEntityType: 'RentalMarketAnalysis',
          outputId: rentalId,
          toolName: 'market-analysis',
        });
      }

      res.json({ success: true, data: analysis });
    } catch (error) {
      if (error instanceof InsufficientComparablesError) {
        await writeMarketAnalysisAudit({
          rentalId,
          userId,
          ipAddress,
          userAgent,
          action: 'MARKET_ANALYSIS_REFUSED',
          severity: AuditSeverity.WARNING,
          details: {
            reason: error.code,
            sampleSize: error.sampleSize,
            askingSampleSize: error.askingSampleSize,
            achievedSampleSize: error.achievedSampleSize,
            minimum: error.minimum,
            filters: error.filters,
          },
        });

        // No model call happened and no figure is derived: the body carries the
        // sample counts and the filters only, so a caller cannot mistake a
        // refusal for a price.
        res.status(409).json({
          success: false,
          error: {
            code: error.code,
            message: error.message,
            minimum: error.minimum,
            sampleSize: error.sampleSize,
            filters: error.filters,
          },
        });
        return;
      }

      if (error instanceof MarketAnalysisNotFoundError) {
        res.status(404).json({
          success: false,
          error: { code: 'RENTAL_NOT_FOUND', message: 'Rental not found' },
        });
        return;
      }

      // A genuine outage (e.g. the database read failed) is the only 500 path;
      // a provider failure is handled inside the service and still returns 200.
      console.error('Error computing market analysis:', error);
      res.status(500).json({
        success: false,
        error: {
          code: 'MARKET_ANALYSIS_FAILED',
          message: 'Market analysis is unavailable right now.',
        },
      });
    }
  }
);

// ---------------------------------------------------------------------------
// Virtual staging (roadmap T1.6)
//
// Declared before the default export so the router is complete when it is
// mounted; everything after the export below is legacy duplicate surface.
//
// Every endpoint is hard-scoped to the rental in the path, and the service
// re-checks the source image's rentalId, so a manager can never stage another
// manager's listing even with a guessed id.
// ---------------------------------------------------------------------------
router.get(
  '/listings/:rentalId/staging/sources',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  virtualStagingController.listSources.bind(virtualStagingController)
);

router.get(
  '/listings/:rentalId/staging',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  virtualStagingController.list.bind(virtualStagingController)
);

router.post(
  '/listings/:rentalId/staging',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  virtualStagingController.create.bind(virtualStagingController)
);

// ---------------------------------------------------------------------------
// Photo-to-listing fact extraction (roadmap T2.11)
//
// A vision model proposes amenities and appliances from ONE stored rental
// photo; a human explicitly applies the subset they accept. Material facts
// (bedrooms, bathrooms, size, rent, schools, safety, neighborhood, protected
// class suitability) are never read from a photo and are never returned here.
// The PhotoListingAnalysis row is the provenance: no completed row, no facts.
// ---------------------------------------------------------------------------
const parsePhotoImageId = (raw: string): number | null => {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const sendPhotoFactError = (res: Response, error: unknown): void => {
  if (error instanceof PhotoFactError) {
    res.status(error.statusCode).json({
      success: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.violations ? { violations: error.violations } : {}),
      },
    });
    return;
  }

  // Provider and database details can carry upstream payloads or keys; only the
  // generic failure leaves this process.
  console.error('Unexpected photo fact extraction error:', error);
  res.status(500).json({
    success: false,
    error: {
      code: 'PHOTO_ANALYSIS_FAILED',
      message: 'Photo fact extraction is unavailable right now.',
    },
  });
};

router.get(
  '/listings/:rentalId/photos/analyses',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const items = await photoFactService.listAnalyses(req.params.rentalId);
      res.json({ success: true, data: { items } });
    } catch (error) {
      sendPhotoFactError(res, error);
    }
  }
);

router.post(
  '/listings/:rentalId/photos/:imageId/analyze',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  async (req: Request, res: Response): Promise<void> => {
    const rentalId = req.params.rentalId;
    const imageId = parsePhotoImageId(req.params.imageId);
    if (imageId === null) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'A positive numeric photo id is required.',
        },
      });
      return;
    }

    try {
      const { analysis, image } = await photoFactService.analyzePhoto({
        rentalId,
        imageId,
        actorId: req.user!.id,
      });

      stampAIDisclosure(req, res, {
        outputType: AIOutputType.IMAGE_ANALYSIS,
        provider: AIProvider.GOOGLE,
        modelName: analysis.model,
        outputEntityType: 'RentalImage',
        outputId: String(imageId),
        toolName: 'photo-fact-extraction',
      });

      try {
        await prisma.aIUsageLog.create({
          data: {
            userId: req.user?.id ?? null,
            toolName: 'photo_fact_extraction',
            input: JSON.stringify({ rentalId, imageId }),
            output: JSON.stringify({
              analysisId: analysis.id,
              roomType: analysis.roomType,
              observationCount: Array.isArray(analysis.observations)
                ? analysis.observations.length
                : 0,
              proposedAmenities: analysis.proposedAmenities,
              proposedAppliances: analysis.proposedAppliances,
            }),
          },
        });
      } catch (usageError) {
        // Usage telemetry is best-effort; it must not fail a completed analysis.
        console.error('Failed to persist photo fact AI usage:', usageError);
      }

      res.json({ success: true, data: { analysis, image } });
    } catch (error) {
      sendPhotoFactError(res, error);
    }
  }
);

router.post(
  '/listings/:rentalId/photos/analyses/:analysisId/apply',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  async (req: Request, res: Response): Promise<void> => {
    try {
      // Only amenities/appliances are read. A human applying facts is not model
      // output, so this route deliberately stamps no AI disclosure.
      const requested = (req.body ?? {}) as { amenities?: unknown; appliances?: unknown };
      const result = await photoFactService.applyFacts({
        rentalId: req.params.rentalId,
        analysisId: req.params.analysisId,
        actorId: req.user!.id,
        amenities: requested.amenities,
        appliances: requested.appliances,
      });
      res.json({ success: true, data: result });
    } catch (error) {
      sendPhotoFactError(res, error);
    }
  }
);

export default router;

// Add these endpoints for full frontend compatibility:

// Direct endpoints for frontend compatibility (matching frontend expectations)
router.get('/competitors', async (req: Request, res: Response) => {
  try {
    // Mock competitor data matching the exact frontend CompetitorData interface
    const competitors = [
      {
        id: 'comp-1',
        name: 'Downtown Luxury Rentals',
        location: [-122.4194, 37.7749], // [longitude, latitude]
        address: '123 Main St, Downtown, CA 94102',
        rentRange: [2400, 3200], // [min, max]
        occupancyRate: 0.94,
        amenities: ['Gym', 'Pool', 'Parking', 'Rooftop Deck'],
        propertyType: 'Luxury Apartments',
        units: 45,
        recentActivity: [
          {
            id: 'activity-1',
            type: 'price_change',
            description: 'Increased rent by 3%',
            date: new Date(),
            impact: 'positive',
            confidence: 0.85
          }
        ],
        marketShare: 0.15
      },
      {
        id: 'comp-2',
        name: 'Riverside Properties',
        location: [-122.4213, 37.7730],
        address: '456 River Ave, Riverside District, CA 94103',
        rentRange: [2200, 3000],
        occupancyRate: 0.89,
        amenities: ['Laundry', 'Parking', 'Pet Friendly'],
        propertyType: 'Mid-Range Apartments',
        units: 32,
        recentActivity: [
          {
            id: 'activity-2',
            type: 'new_listing',
            description: 'New property acquisition',
            date: new Date(Date.now() - 86400000),
            impact: 'positive',
            confidence: 0.78
          }
        ],
        marketShare: 0.12
      },
      {
        id: 'comp-3',
        name: 'City View Apartments',
        location: [-122.4185, 37.7765],
        address: '789 View St, Midtown, CA 94104',
        rentRange: [2000, 2800],
        occupancyRate: 0.91,
        amenities: ['Gym', 'Laundry', 'Pet Friendly', 'Parking'],
        propertyType: 'Standard Apartments',
        units: 28,
        recentActivity: [
          {
            id: 'activity-3',
            type: 'renovation',
            description: 'Kitchen renovations completed',
            date: new Date(Date.now() - 172800000),
            impact: 'positive',
            confidence: 0.82
          }
        ],
        marketShare: 0.10
      }
    ];

    res.json(competitors);
  } catch (error: any) {
    console.error('Error fetching competitors:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch competitor data'
    });
  }
});

router.get('/opportunities', async (req: Request, res: Response) => {
  try {
    // Mock market opportunities data matching MarketOpportunity interface exactly
    const opportunities = [
      {
        id: 'opp-1',
        title: 'Emerging Neighborhood Opportunity',
        description: 'Northside district showing 12% rent growth potential',
        type: 'location',
        priority: 'high',
        potentialImpact: '15% rent increase',
        confidence: { value: 87, explanation: 'High confidence based on recent market trends and growth indicators' },
        actionItems: ['Research local market trends', 'Evaluate property acquisition costs', 'Assess neighborhood development plans'],
        timeline: '6-12 months',
        estimatedROI: 15
      },
      {
        id: 'opp-2',
        title: 'Kitchen Renovation ROI',
        description: 'Properties with outdated kitchens can achieve 8-12% rent increase',
        type: 'pricing',
        priority: 'medium',
        potentialImpact: '10% rent increase',
        confidence: { value: 92, explanation: 'Very high confidence based on similar renovation projects in the area' },
        actionItems: ['Survey existing kitchen conditions', 'Get contractor quotes', 'Plan renovation schedule'],
        timeline: '3-6 months',
        estimatedROI: 25
      },
      {
        id: 'opp-3',
        title: 'EV Charging Station Addition',
        description: 'Adding EV charging can justify 5-8% rent premium',
        type: 'amenity',
        priority: 'medium',
        potentialImpact: '7% rent increase',
        confidence: { value: 89, explanation: 'High confidence based on growing EV adoption and tenant preferences' },
        actionItems: ['Assess parking space availability', 'Research EV charging equipment costs', 'Check local regulations'],
        timeline: '1-3 months',
        estimatedROI: 18
      }
    ];

    res.json(opportunities);
  } catch (error: any) {
    console.error('Error fetching opportunities:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch market opportunities'
    });
  }
});

router.get('/trends', async (req: Request, res: Response) => {
  try {
    // Mock market trends data matching MarketTrend interface
    const trends = [
      {
        id: 'trend-1',
        metric: 'Average Rental Rate',
        currentValue: 2750,
        previousValue: 2641,
        change: 109,
        changePercent: 4.2,
        trend: 'up',
        timeframe: '3 months',
        unit: 'USD',
        category: 'rent'
      },
      {
        id: 'trend-2',
        metric: 'Occupancy Rate',
        currentValue: 92,
        previousValue: 91.9,
        change: 0.1,
        changePercent: 0.1,
        trend: 'stable',
        timeframe: '6 months',
        unit: '%',
        category: 'demand'
      },
      {
        id: 'trend-3',
        metric: 'Market Demand Growth',
        currentValue: 118,
        previousValue: 100,
        change: 18,
        changePercent: 18,
        trend: 'up',
        timeframe: '2 months',
        unit: 'index',
        category: 'demand'
      }
    ];

    res.json(trends);
  } catch (error: any) {
    console.error('Error fetching trends:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch market trends'
    });
  }
});

router.get('/forecasts', async (req: Request, res: Response) => {
  try {
    // Mock demand forecasts data matching DemandForecast interface exactly
    const forecasts = [
      {
        id: 'forecast-1',
        period: 'Q4 2025',
        predictedDemand: 108,
        confidence: { value: 82, level: 'high' },
        factors: [
          { name: 'Economic Growth', impact: 0.25, description: 'Positive GDP indicators', weight: 0.4 },
          { name: 'Job Market', impact: 0.20, description: 'Employment rate improvements', weight: 0.3 },
          { name: 'Seasonal Demand', impact: 0.15, description: 'Holiday season rental patterns', weight: 0.3 }
        ],
        seasonalAdjustment: 1.05,
        trendDirection: 'increasing'
      },
      {
        id: 'forecast-2',
        period: 'Next 6 Months',
        predictedDemand: 106,
        confidence: { value: 79, level: 'medium' },
        factors: [
          { name: 'Inflation Trends', impact: 0.30, description: 'Cost of living adjustments', weight: 0.35 },
          { name: 'Supply Constraints', impact: 0.25, description: 'Limited new construction', weight: 0.35 },
          { name: 'Interest Rates', impact: -0.10, description: 'Potential rate increases', weight: 0.3 }
        ],
        seasonalAdjustment: 1.02,
        trendDirection: 'increasing'
      },
      {
        id: 'forecast-3',
        period: 'Next 4 Months',
        predictedDemand: 100.2,
        confidence: { value: 86, level: 'high' },
        factors: [
          { name: 'Market Stability', impact: 0.10, description: 'Consistent demand patterns', weight: 0.4 },
          { name: 'Competitive Positioning', impact: 0.05, description: 'Strong market presence', weight: 0.3 },
          { name: 'Economic Conditions', impact: 0.02, description: 'Stable employment rates', weight: 0.3 }
        ],
        seasonalAdjustment: 1.01,
        trendDirection: 'stable'
      }
    ];

    res.json(forecasts);
  } catch (error: any) {
    console.error('Error fetching forecasts:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch demand forecasts'
    });
  }
});

// Additional endpoints for other frontend calls
router.get('/', async (req: Request, res: Response) => {
  try {
    res.json({
      success: true,
      data: { message: 'AI service overview' }
    });
  } catch (error: any) {
    console.error('Error fetching AI overview:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch AI overview'
    });
  }
});


router.post('/feedback', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { type, rating, comment } = req.body;

    res.json({
      success: true,
      data: { message: 'Feedback submitted successfully' }
    });
  } catch (error: any) {
    console.error('Error submitting feedback:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to submit feedback'
    });
  }
});

router.get('/alerts', authenticateToken, async (req: Request, res: Response) => {
  try {
    const alerts = [
      {
        id: 'alert-1',
        type: 'price_increase',
        title: 'Competitor Price Increase',
        description: 'Downtown Luxury Rentals increased prices by 3%',
        severity: 'medium',
        timestamp: new Date().toISOString()
      },
      {
        id: 'alert-2',
        type: 'new_competitor',
        title: 'New Market Entrant',
        description: 'New property management company entering the area',
        severity: 'low',
        timestamp: new Date(Date.now() - 86400000).toISOString()
      }
    ];

    res.json({
      success: true,
      data: alerts
    });
  } catch (error: any) {
    console.error('Error fetching alerts:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch alerts'
    });
  }
});

router.get('/valuation', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { propertyId } = req.query;

    const valuation = {
      propertyId: propertyId || 'default',
      estimatedValue: 450000,
      confidence: 0.85,
      comparables: [
        { id: 'comp-1', address: '123 Main St', value: 445000, distance: 0.5 },
        { id: 'comp-2', address: '456 Oak Ave', value: 460000, distance: 0.8 },
        { id: 'comp-3', address: '789 Pine Dr', value: 435000, distance: 1.2 }
      ],
      factors: {
        location: 0.9,
        condition: 0.8,
        marketTrends: 0.85
      },
      lastUpdated: new Date().toISOString()
    };

    res.json({
      success: true,
      data: valuation
    });
  } catch (error: any) {
    console.error('Error fetching property valuation:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch property valuation'
    });
  }
});

router.post('/investment-analysis', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { propertyIds } = req.body;

    const analysis = {
      properties: propertyIds || [],
      totalInvestment: 1200000,
      projectedROI: 0.12,
      annualCashFlow: 85000,
      breakEvenYears: 8.5,
      riskScore: 0.65,
      recommendations: [
        'Consider renovating kitchen for higher rental income',
        'Monitor local market trends quarterly',
        'Maintain occupancy above 90% for optimal returns'
      ],
      lastUpdated: new Date().toISOString()
    };

    res.json({
      success: true,
      data: analysis
    });
  } catch (error: any) {
    console.error('Error performing investment analysis:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to perform investment analysis'
    });
  }
});

router.get('/rental-analysis', authenticateToken, async (req: Request, res: Response) => {
  try {
    const { location } = req.query;

    const analysis = {
      location: location || 'Downtown',
      averageRent: 2750,
      medianRent: 2650,
      rentGrowth: 0.042,
      occupancyRate: 0.92,
      daysOnMarket: 18,
      demandScore: 0.88,
      supplyScore: 0.76,
      recommendations: [
        'Current market favors landlords',
        'Consider rent increases of 3-5%',
        'High demand for 1-2 bedroom units'
      ],
      lastUpdated: new Date().toISOString()
    };

    res.json({
      success: true,
      data: analysis
    });
  } catch (error: any) {
    console.error('Error fetching rental market analysis:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to fetch rental market analysis'
    });
  }
});

// AI Communication endpoints (for aiService.ts)
router.get('/communication/settings', authenticateToken, async (req: Request, res: Response) => {
  // Implementation needed
});

router.post('/communication/generate', authenticateToken, async (req: Request, res: Response) => {
  // Implementation needed
});

// AI Recommendations endpoint (for aiInsightsService.ts)
router.post('/recommendations', authenticateToken, async (req: Request, res: Response) => {
  // Implementation needed
});

