import { Request, Response } from 'express';
import { DocumentType, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { aiOrchestrationService } from '../services/aiOrchestrationService';
import { clampInt, parseDateBound, parsePage, queryString } from '../utils/listQuery';

/**
 * Relations needed to project a Document into the dashboard shape. `Lease` is
 * only needed for its tenantId: a document may be attached to a lease without
 * carrying a tenant column of its own.
 */
const DOCUMENT_INCLUDE = {
  User: { select: { firstName: true, lastName: true, email: true } },
  Lease: { select: { tenantId: true } },
} as const;

type DocumentWithRelations = Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>;

function personName(user: { firstName: string; lastName: string; email: string }): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

function rentalIdFromQuery(...values: Array<string | undefined>): string | undefined {
  return values.find((value): value is string => Boolean(value));
}

function mapDocument(document: DocumentWithRelations) {
  return {
    id: document.id,
    name: document.name,
    fileUrl: document.url,
    fileType: document.mimeType ?? document.type,
    fileSize: document.size ?? 0,
    uploadedBy: document.uploadedById,
    propertyId: document.rentalId,
    tenantId: document.Lease?.tenantId ?? null,
    leaseId: document.leaseId,
    maintenanceId: document.maintenanceRequestId,
    tags: [] as string[],
    sharedWith: [] as string[],
    version: 1,
    permissions: 'private',
    uploadedAt: document.uploadedAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    uploadedByName: personName(document.User),
  };
}

class DocumentController {
  /**
   * GET /api/documents
   *
   * Paginated document library for the dashboard. The table asks for a richer
   * shape than the `Document` row (tags, sharing, version, permissions) that
   * this schema does not model yet, so those fields are returned as their safe
   * defaults — the UI renders them without a follow-up call.
   */
  async listDocuments(req: Request, res: Response): Promise<Response> {
    try {
      const page = parsePage(req.query.page);
      const limit = clampInt(req.query.limit, 10, 1, 100);

      const where: Prisma.DocumentWhereInput = {};

      const search = queryString(req.query.search);
      if (search) {
        where.OR = [
          { name: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ];
      }

      const typeParam = queryString(req.query.type)?.toUpperCase();
      if (typeParam) {
        // The enum is uppercase; accept any casing from the query string but
        // never silently widen an unknown value to "all documents".
        const knownTypes: string[] = Object.values(DocumentType);
        if (!knownTypes.includes(typeParam)) {
          return res.status(200).json({ data: [], total: 0 });
        }
        where.type = typeParam as DocumentType;
      }

      const entityId = queryString(req.query.entityId);
      const propertyId = queryString(req.query.propertyId);
      if (entityId && propertyId && entityId !== propertyId) {
        // The two params target the same column (rentalId); contradictory
        // values cannot describe any document.
        return res.status(200).json({ data: [], total: 0 });
      }
      const rentalId = rentalIdFromQuery(entityId, propertyId);
      if (rentalId) where.rentalId = rentalId;

      const tenantId = queryString(req.query.tenantId);
      if (tenantId) where.Lease = { tenantId };

      const leaseId = queryString(req.query.leaseId);
      if (leaseId) where.leaseId = leaseId;

      const dateFrom = parseDateBound(req.query.dateFrom, false);
      const dateTo = parseDateBound(req.query.dateTo, true);
      if (dateFrom || dateTo) {
        where.uploadedAt = {
          ...(dateFrom ? { gte: dateFrom } : {}),
          ...(dateTo ? { lte: dateTo } : {}),
        };
      }

      const skip = (page - 1) * limit;
      const [total, documents] = await Promise.all([
        prisma.document.count({ where }),
        prisma.document.findMany({
          where,
          orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
          skip,
          take: limit,
          include: DOCUMENT_INCLUDE,
        }),
      ]);

      return res.status(200).json({ data: documents.map(mapDocument), total });
    } catch (error) {
      console.error('Failed to list documents', error);
      return res.status(500).json({ status: 'error', message: 'Failed to list documents' });
    }
  }

  async generateLease(req: Request, res: Response) {
    try {
      const {
        rentalId, // Changed from propertyId and unitId to rentalId
        tenantId,
        startDate,
        endDate,
        rentAmount,
        securityDeposit,
      } = req.body;

      const lease = await aiOrchestrationService.generateLeaseAgreement(
        rentalId, // Now using single rentalId instead of propertyId and unitId
        tenantId,
        new Date(startDate),
        new Date(endDate),
        rentAmount,
        securityDeposit
      );

      res.status(201).json(lease);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  }
}

export default new DocumentController();
