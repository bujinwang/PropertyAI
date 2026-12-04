import http from 'http';
import request from 'supertest';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

/**
 * AI disclosure ledger — production wiring on /api/ai.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `aiDisclosureMiddleware` + `setAIDisclosureMetadata` were tested in isolation
 * (phase1-compliance.test.ts) but no production route ever stamped metadata, so
 * the ledger was permanently empty and every generated response went out with
 * no X-AI-* headers. These tests drive the real router (no mini express app) and
 * assert the ledger row, the headers and the body field together.
 *
 * The vendor SDK is mocked at the service boundary: the subject of these tests
 * is the disclosure wiring, not Gemini/Hugging Face availability, and no test
 * run should touch the network.
 *
 * THE CONTRACT PINNED BELOW
 * -------------------------
 *  1. POST /api/ai/generate (Gemini text) -> X-AI-Disclosure-Id, body.aiDisclosure,
 *     one AIDisclosure row (TEXT_GENERATION / GOOGLE / gemini-pro / GeneratedText)
 *     attributed to the caller, plus its AIInteractionLog child row.
 *  2. POST /api/ai/lease-summary -> same, with outputEntityType "LeaseSummary".
 *  3. A generation that FAILS mints no disclosure: the 502 body carries no
 *     aiDisclosure and no header, because no AI output reached the caller.
 *  4. Plain stats/list endpoints stay untouched: /usage-stats carries neither.
 */

jest.mock('../services/ai.service', () => ({
  aiService: {
    generateText: jest.fn(),
    tryAnalyzeSentiment: jest.fn(),
    tryExtractEntities: jest.fn(),
    classifyText: jest.fn(),
    chat: jest.fn(),
    generatePropertyDescription: jest.fn(),
    tryAnalyzeMaintenanceRequest: jest.fn(),
    generateLeaseSummary: jest.fn(),
    translateText: jest.fn(),
    tryExtractKeywords: jest.fn(),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { aiService } = require('../services/ai.service');

const generateText = aiService.generateText as jest.Mock;
const tryAnalyzeSentiment = aiService.tryAnalyzeSentiment as jest.Mock;
const generateLeaseSummary = aiService.generateLeaseSummary as jest.Mock;

let server: http.Server;

describe('AI disclosure ledger wiring on /api/ai', () => {
  let user: { id: string };
  let token: string;

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);

  const disclosureIdOf = (res: request.Response): string => {
    const id = res.headers['x-ai-disclosure-id'];
    expect(typeof id).toBe('string');
    return id as string;
  };

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    user = await prisma.user.create({
      data: {
        email: 'ai-disclosure-wiring@example.com',
        password: await bcrypt.hash('password123', 10),
        firstName: 'Disclosure',
        lastName: 'Wiring',
        role: 'ADMIN',
      },
      select: { id: true },
    });

    // Signed directly: independent of the login throttle and bcrypt cost.
    token = jwt.sign(
      { id: user.id, email: 'ai-disclosure-wiring@example.com', role: 'ADMIN' },
      process.env.JWT_SECRET as string,
      { expiresIn: '1h' }
    );
  }, 60000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('POST /api/ai/generate persists a TEXT_GENERATION disclosure and stamps the response', async () => {
    generateText.mockResolvedValue({
      text: 'Sunlit two-bedroom with a renovated kitchen.',
      confidence: 0.9,
      metadata: { model: 'gemini-pro' },
    });

    const before = await prisma.aIDisclosure.count();
    const res = await auth(request(server).post('/api/ai/generate')).send({
      text: 'Write a listing blurb for a two-bedroom unit.',
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    const disclosureId = disclosureIdOf(res);
    expect(res.headers['x-ai-model']).toBe('GOOGLE:gemini-pro');
    expect(res.headers['x-ai-acknowledgment-required']).toBe('true');
    expect(res.body.aiDisclosure).toEqual({
      id: disclosureId,
      shown: false,
      acknowledgmentRequired: true,
    });

    const row = await prisma.aIDisclosure.findUnique({ where: { id: disclosureId } });
    expect(row).not.toBeNull();
    expect(row!.outputType).toBe('TEXT_GENERATION');
    expect(row!.provider).toBe('GOOGLE');
    expect(row!.modelName).toBe('gemini-pro');
    expect(row!.outputEntityType).toBe('GeneratedText');
    expect(row!.shownToUserId).toBe(user.id);
    expect(row!.acknowledgmentRequired).toBe(true);

    // Exactly one row for exactly one generated response.
    expect(await prisma.aIDisclosure.count()).toBe(before + 1);

    const interaction = await prisma.aIInteractionLog.findFirst({
      where: { disclosureId },
    });
    expect(interaction).not.toBeNull();
    expect(interaction!.provider).toBe('GOOGLE');
    expect(interaction!.modelName).toBe('gemini-pro');
    expect(interaction!.userId).toBe(user.id);
  });

  it('POST /api/ai/lease-summary records outputEntityType LeaseSummary', async () => {
    generateLeaseSummary.mockResolvedValue({
      text: 'Twelve-month term; rent due on the first.',
      confidence: 0.9,
      metadata: {},
    });

    const res = await auth(request(server).post('/api/ai/lease-summary')).send({
      leaseText: 'LEASE AGREEMENT ... twelve (12) months ...',
    });

    expect(res.status).toBe(200);
    const disclosureId = disclosureIdOf(res);
    expect(res.body.aiDisclosure.id).toBe(disclosureId);

    const row = await prisma.aIDisclosure.findUnique({ where: { id: disclosureId } });
    expect(row).not.toBeNull();
    expect(row!.outputType).toBe('TEXT_GENERATION');
    expect(row!.provider).toBe('GOOGLE');
    expect(row!.modelName).toBe('gemini-pro');
    expect(row!.outputEntityType).toBe('LeaseSummary');
    expect(row!.shownToUserId).toBe(user.id);
  });

  it('does not mint a disclosure when generation fails before any output exists', async () => {
    tryAnalyzeSentiment.mockRejectedValue(new Error('vendor down'));

    const before = await prisma.aIDisclosure.count();
    const res = await auth(request(server).post('/api/ai/sentiment')).send({
      text: 'The unit was spotless and the manager was helpful.',
    });

    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.headers['x-ai-disclosure-id']).toBeUndefined();
    expect(res.body.aiDisclosure).toBeUndefined();
    expect(await prisma.aIDisclosure.count()).toBe(before);
  });

  it('leaves non-generating endpoints untouched', async () => {
    const before = await prisma.aIDisclosure.count();
    const res = await auth(request(server).get('/api/ai/usage-stats'));

    expect(res.status).toBe(200);
    expect(res.headers['x-ai-disclosure-id']).toBeUndefined();
    expect(res.body.aiDisclosure).toBeUndefined();
    expect(await prisma.aIDisclosure.count()).toBe(before);
  });
});
