import { Request, Response } from 'express';
import { prisma } from '../config/database';
import { acknowledgeDisclosure } from '../middleware/aiDisclosure.middleware';

/**
 * Disclosure rows are personal: each one records that a specific model output
 * was attached to a specific person's response. Admins may read across users
 * for compliance review; everyone else is confined to their own rows, whatever
 * the query string asks for.
 */
function isAdmin(req: Request): boolean {
  return req.user?.role === 'ADMIN';
}

export class AIDisclosureController {
  async acknowledge(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });

      const existing = await prisma.aIDisclosure.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ success: false, message: 'Disclosure not found' });

      // An acknowledgment is a statement by the person who was shown the output.
      // Letting any authenticated caller acknowledge any id would manufacture
      // consent on someone else's behalf, so only the addressee (or an admin
      // correcting a record) may do it.
      const isAddressee = existing.shownToUserId === userId;
      const isAdmin = req.user?.role === 'ADMIN';
      if (!isAddressee && !isAdmin) {
        return res.status(403).json({ success: false, message: 'This disclosure was not shown to you' });
      }

      const disclosure = await acknowledgeDisclosure(id, userId);

      await prisma.auditEntry.create({
        data: {
          action: 'AI_DISCLOSURE_ACKNOWLEDGED',
          actionType: 'ACKNOWLEDGMENT',
          entityType: 'AIDisclosure',
          entityId: id,
          entitySubType: disclosure.outputEntityType,
          correlationId: id,
          complianceType: 'AI_DISCLOSURE',
          severity: 'INFO',
          ipAddress: req.ip,
          userAgent: req.headers['user-agent'],
          details: { userId, onBehalfOfAddressee: isAddressee },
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
      // A non-admin may filter within their own rows but cannot widen to
      // someone else's by supplying shownToUserId.
      where.shownToUserId = isAdmin(req) ? shownToUserId || undefined : req.user?.id;
      if (acknowledged !== undefined) {
        // `acknowledged` is about the person's response, not about whether the
        // output was rendered; those are separate columns and separate obligations.
        where.acknowledgedAt = acknowledged === 'true' ? { not: null } : null;
      }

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
      if (!isAdmin(req) && disclosure.shownToUserId !== req.user?.id) {
        return res.status(403).json({ success: false, message: 'This disclosure was not shown to you' });
      }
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
        // Anything required-but-unacknowledged is banner material. Filtering on
        // `disclosureShown` would hide every row, because the disclosure row is
        // written before the response is rendered and only flips on acknowledge.
        where: { shownToUserId: userId, acknowledgmentRequired: true, acknowledgedAt: null },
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
      where.userId = isAdmin(req) ? userId || undefined : req.user?.id;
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
      // The trail is evidence, not a public feed: scope it to the caller's own
      // disclosures unless the caller is an admin reviewing the system.
      if (!isAdmin(req)) where.shownToUserId = req.user?.id;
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

