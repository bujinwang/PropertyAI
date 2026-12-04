import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/database';
import { AIOutputType, AIProvider } from '@prisma/client';

export interface AIDisclosureMetadata {
  outputType: AIOutputType;
  provider: AIProvider;
  modelName: string;
  modelVersion?: string;
  promptHash?: string;
  inputSummary?: string;
  outputId?: string;
  outputEntityType: string;
  acknowledgmentRequired?: boolean;
  // Optional usage facts. The interaction row is only written when `toolName` is
  // supplied: a row with a placeholder tool and zero tokens is worse than no row,
  // because it looks like evidence and cannot be joined to AIUsageLog.
  toolName?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  wasFallback?: boolean;
}

// Set metadata on response - synchronous
export function setAIDisclosureMetadata(
  metadata: AIDisclosureMetadata
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction) => {
    res.aiDisclosureMetadata = metadata;
    next();
  };
}

export async function aiDisclosureMiddleware(req: Request, res: Response, next: NextFunction) {
  const originalJson = res.json.bind(res);

  // The disclosure row must exist BEFORE the response is written: the body and
  // the X-AI-* headers both carry data derived from it. Firing the insert and
  // immediately calling the real res.json() sent the response first and then
  // threw ERR_HTTP_HEADERS_SENT when the headers were stamped.
  res.json = function (body: any) {
    const metadata = res.aiDisclosureMetadata;

    if (!metadata) return originalJson(body);

    // Default to requiring acknowledgment when the caller omits the flag, so the
    // header, the body field and the stored row never disagree.
    const acknowledgmentRequired = metadata.acknowledgmentRequired ?? true;

    createAIDisclosure(metadata, req.user?.id)
      .then((disclosure) => {
        if (body && typeof body === 'object') {
          body.aiDisclosure = {
            id: disclosure.id,
            shown: false,
            acknowledgmentRequired: disclosure.acknowledgmentRequired,
          };
        }
        res.setHeader('X-AI-Disclosure-Id', disclosure.id);
        res.setHeader('X-AI-Model', metadata.provider + ':' + metadata.modelName);
        if (acknowledgmentRequired) {
          res.setHeader('X-AI-Acknowledgment-Required', 'true');
        }
        return originalJson(body);
      })
      .catch((err) => {
        // A logging failure must never break the AI response the caller paid for.
        console.error('Failed to create AI disclosure record:', err);
        return originalJson(body);
      });

    return res;
  };

  next();
}

async function createAIDisclosure(metadata: AIDisclosureMetadata, userId?: string) {
  const disclosure = await prisma.aIDisclosure.create({
    data: {
      outputType: metadata.outputType,
      provider: metadata.provider,
      modelName: metadata.modelName,
      modelVersion: metadata.modelVersion,
      promptHash: metadata.promptHash,
      inputSummary: metadata.inputSummary,
      outputId: metadata.outputId,
      outputEntityType: metadata.outputEntityType,
      shownToUserId: userId,
      disclosureShown: false,
      acknowledgmentRequired: metadata.acknowledgmentRequired ?? true,
    },
  });

  if (metadata.toolName) {
    await prisma.aIInteractionLog.create({
      data: {
        disclosureId: disclosure.id,
        userId: userId,
        toolName: metadata.toolName,
        provider: metadata.provider,
        modelName: metadata.modelName,
        inputTokens: metadata.inputTokens,
        outputTokens: metadata.outputTokens,
        latencyMs: metadata.latencyMs,
        wasFallback: metadata.wasFallback ?? false,
        disclosureShown: false,
      },
    });
  }

  return disclosure;
}

export async function acknowledgeDisclosure(disclosureId: string, userId: string) {
  return prisma.aIDisclosure.update({
    where: { id: disclosureId },
    data: {
      disclosureShown: true,
      disclosureShownAt: new Date(),
      acknowledgedAt: new Date(),
      acknowledgedById: userId,
    },
  });
}

export async function logAIInteraction(data: {
  disclosureId?: string;
  userId?: string;
  toolName: string;
  provider?: string;
  modelName?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  wasFallback?: boolean;
  disclosureShown?: boolean;
}) {
  return prisma.aIInteractionLog.create({
    data: {
      disclosureId: data.disclosureId,
      userId: data.userId,
      toolName: data.toolName,
      provider: data.provider,
      modelName: data.modelName,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      latencyMs: data.latencyMs,
      wasFallback: data.wasFallback ?? false,
      disclosureShown: data.disclosureShown ?? false,
    },
  });
}
