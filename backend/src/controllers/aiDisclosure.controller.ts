import { Request, Response } from 'express';
import { prisma } from '../config/database';
import { acknowledgeDisclosure } from '../middleware/aiDisclosure.middleware';

export class AIDisclosureController {
  async acknowledge(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

      const disclosure = await acknowledgeDisclosure(id, userId);

      await prisma.auditEntry.create({
        data: {
          action: 'AI_DISCLOSURE_ACKNOWLEDGED',
          entityType: 'AIDisclosure',
          entityId: id,
          complianceType: 'ADA',
          severity: 'INFO',
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          details: { userId },
        },
      });

      return res.json({ success: true, data: disclosure });
    } catch (error: any) {
      return res.status(400).json({ success: false, message: error.message });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const { outputType, provider, shownToUserId, acknowledged, limit = '50', offset = '0' } = req.query;
      const where: any = {};
      if (outputType) where.outputType = outputType;
      if (provider) where.provider = provider;
      if (shownToUserId) where.shownToUserId = shownToUserId;
      if (acknowledged !== undefined) where.disclosureShown = acknowledged === 'true';

      const [disclosures, total] = await Promise.all([
        prisma.aIDisclosure.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: parseInt(limit as string, 10),
          skip: parseInt(offset as string, 10),
          include: {
            ShownToUser: { select: { id: true, email: true } },
            AcknowledgedBy: { select: { id: true, email: true } },
          },
        }),
        prisma.aIDisclosure.count({ where }),
      ]);

      return res.json({
        success: true,
        data: disclosures,
        pagination: { total, limit: parseInt(limit as string, 10), offset: parseInt(offset as string, 10) },
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to list disclosures' });
    }
  }

  async get(req: Request, res: Response) {
    try {
      const disclosure = await prisma.aIDisclosure.findUnique({
        where: { id: req.params.id },
        include: {
          ShownToUser: { select: { id: true, email: true } },
          AcknowledgedBy: { select: { id: true, email: true } },
          InteractionLogs: { orderBy: { createdAt: 'desc' } },
        },
      });
      if (!disclosure) return res.status(404).json({ success: false, message: 'Disclosure not found' });
      return res.json({ success: true, data: disclosure });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get disclosure' });
    }
  }

  async getBanner(req: Request, res: Response) {
    try {
      const userId = req.user?.id;
      if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

      const pending = await prisma.aIDisclosure.findMany({
        where: { shownToUserId: userId, disclosureShown: true, acknowledgedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 5,
      });

      return res.json({ success: true, data: pending });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get disclosure banner' });
    }
  }

  async getInteractions(req: Request, res: Response) {
    try {
      const { userId, toolName, limit = '50', offset = '0' } = req.query;
      const where: any = {};
      if (userId) where.userId = userId;
      if (toolName) where.toolName = toolName;

      const [logs, total] = await Promise.all([
        prisma.aIInteractionLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: parseInt(limit as string, 10),
          skip: parseInt(offset as string, 10),
          include: {
            Disclosure: { select: { id: true, outputType: true, modelName: true } },
            User: { select: { id: true, email: true } },
          },
        }),
        prisma.aIInteractionLog.count({ where }),
      ]);

      return res.json({
        success: true,
        data: logs,
        pagination: { total, limit: parseInt(limit as string, 10), offset: parseInt(offset as string, 10) },
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get interactions' });
    }
  }

  async getAuditTrail(req: Request, res: Response) {
    try {
      const { from, to } = req.query;
      const where: any = {};
      if (from || to) {
        where.createdAt = {};
        if (from) where.createdAt.gte = new Date(from as string);
        if (to) where.createdAt.lte = new Date(to as string);
      }

      const disclosures = await prisma.aIDisclosure.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          ShownToUser: { select: { id: true, email: true } },
          AcknowledgedBy: { select: { id: true, email: true } },
          InteractionLogs: { orderBy: { createdAt: 'desc' } },
        },
      });

      return res.json({ success: true, data: disclosures });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: 'Failed to get audit trail' });
    }
  }
}

export const aiDisclosureController = new AIDisclosureController();

