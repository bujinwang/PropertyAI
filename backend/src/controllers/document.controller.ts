import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Request, Response } from 'express';
import { DocumentType, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { aiOrchestrationService } from '../services/aiOrchestrationService';
import { isOperator } from '../utils/rentalAccess';
import { clampInt, parseDateBound, parsePage, queryString } from '../utils/listQuery';

/**
 * Local storage root for uploaded documents. Kept on disk (not S3) so the
 * dashboard works in development and CI without cloud credentials; the URL
 * saved on the row is the /uploads path the guarded static mount serves.
 * Point DOCUMENT_UPLOAD_DIR elsewhere to move the bytes.
 */
const DOCUMENT_DIR = process.env.DOCUMENT_UPLOAD_DIR
  ? path.resolve(process.env.DOCUMENT_UPLOAD_DIR)
  : path.join(__dirname, '../../uploads/documents');

/** Public URL prefix that maps onto DOCUMENT_DIR. */
const DOCUMENT_URL_PREFIX = '/uploads/documents/';

/** Hard stop for a single upload; multer enforces the same number in the route. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/**
 * Relations needed to project a Document into the dashboard shape. `Lease` is
 * only needed for its tenantId: a document may be attached to a lease without
 * carrying a tenant column of its own.
 */
const DOCUMENT_INCLUDE = {
  User: { select: { firstName: true, lastName: true, email: true } },
  Lease: { select: { tenantId: true } },
  Rental: { select: { unitNumber: true, title: true } },
  Folder: { select: { id: true, name: true } },
  Shares: {
    select: {
      userId: true,
      User: { select: { firstName: true, lastName: true, email: true } },
    },
  },
} as const;

type DocumentWithRelations = Prisma.DocumentGetPayload<{ include: typeof DOCUMENT_INCLUDE }>;

function personName(user: { firstName: string; lastName: string; email: string }): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email;
}

function mapDocument(document: DocumentWithRelations) {
  const sharedWith = document.Shares.map((share) => share.userId);
  return {
    id: document.id,
    name: document.name,
    description: document.description ?? undefined,
    fileUrl: document.url,
    fileType: document.mimeType ?? document.type,
    fileSize: document.size ?? 0,
    uploadedBy: document.uploadedById,
    propertyId: document.rentalId,
    tenantId: document.Lease?.tenantId ?? null,
    leaseId: document.leaseId,
    maintenanceId: document.maintenanceRequestId,
    folderId: document.folderId,
    folderName: document.Folder?.name ?? null,
    tags: document.tags,
    sharedWith,
    sharedWithNames: document.Shares.map((share) => personName(share.User)),
    version: document.version,
    // Sharing is derived, not stored: a document is 'shared' exactly when it
    // has at least one grant. There is no public-link concept yet.
    permissions: sharedWith.length > 0 ? 'shared' : 'private',
    uploadedAt: document.uploadedAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
    uploadedByName: personName(document.User),
    propertyName: document.Rental
      ? document.Rental.unitNumber ?? document.Rental.title ?? undefined
      : undefined,
  };
}

function mapVersion(version: {
  id: string;
  version: number;
  url: string;
  size: number | null;
  mimeType: string | null;
  uploadedById: string;
  createdAt: Date;
  UploadedBy?: { firstName: string; lastName: string; email: string };
}) {
  return {
    id: version.id,
    documentId: undefined as string | undefined,
    version: version.version,
    fileUrl: version.url,
    fileSize: version.size ?? 0,
    fileType: version.mimeType ?? 'application/octet-stream',
    uploadedBy: version.uploadedById,
    uploadedByName: version.UploadedBy ? personName(version.UploadedBy) : undefined,
    uploadedAt: version.createdAt.toISOString(),
  };
}

function rentalIdFromQuery(...values: Array<string | undefined>): string | undefined {
  return values.find((value): value is string => Boolean(value));
}

/** Parse a tag list that may arrive as JSON or as a comma-separated string. */
export function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean);
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean);
    }
  } catch {
    // Not JSON: fall through to comma separation.
  }
  return raw.split(',').map((tag) => tag.trim()).filter(Boolean);
}

const EXTENSION_TYPES: Record<string, DocumentType> = {
  '.pdf': 'OTHER',
  '.doc': 'CONTRACT',
  '.docx': 'CONTRACT',
  '.txt': 'OTHER',
  '.csv': 'OTHER',
  '.xls': 'INVOICE',
  '.xlsx': 'INVOICE',
  '.jpg': 'PROPERTY_PHOTO',
  '.jpeg': 'PROPERTY_PHOTO',
  '.png': 'PROPERTY_PHOTO',
  '.webp': 'PROPERTY_PHOTO',
  '.gif': 'PROPERTY_PHOTO',
};

function inferType(name: string, mimeType: string | undefined): DocumentType {
  const extension = path.extname(name).toLowerCase();
  if (EXTENSION_TYPES[extension]) {
    return EXTENSION_TYPES[extension];
  }
  if (mimeType?.startsWith('image/')) {
    return 'PROPERTY_PHOTO';
  }
  if (/lease|agreement/i.test(name)) {
    return 'LEASE';
  }
  return 'OTHER';
}

async function ensureDocumentDir(): Promise<void> {
  await fs.promises.mkdir(DOCUMENT_DIR, { recursive: true });
}

/** Persist an uploaded buffer under a random name and return its public URL. */
async function storeFile(buffer: Buffer, originalName: string): Promise<string> {
  await ensureDocumentDir();
  const extension = path.extname(originalName).toLowerCase().replace(/[^.a-z0-9]/g, '');
  const fileName = `${crypto.randomUUID()}${extension}`;
  await fs.promises.writeFile(path.join(DOCUMENT_DIR, fileName), buffer);
  return `${DOCUMENT_URL_PREFIX}${fileName}`;
}

/** Best-effort removal of the bytes behind a stored document URL. */
async function removeFile(url: string): Promise<void> {
  if (!url.startsWith(DOCUMENT_URL_PREFIX)) {
    return;
  }
  const fileName = path.basename(url);
  if (fileName !== url.slice(DOCUMENT_URL_PREFIX.length)) {
    return;
  }
  await fs.promises.unlink(path.join(DOCUMENT_DIR, fileName)).catch(() => undefined);
}

const UNKNOWN_USER = 'That user does not exist';

/** Read `documentIds` from a bulk body; null when the array is empty or malformed. */
function readDocumentIds(req: Request): string[] | null {
  const raw = req.body?.documentIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((value) => typeof value !== 'string')) {
    return null;
  }
  return Array.from(new Set(raw as string[]));
}

class DocumentController {
  /**
   * GET /api/documents
   *
   * Paginated document library for the dashboard.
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
          { tags: { has: search } },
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

      const maintenanceId = queryString(req.query.maintenanceId);
      if (maintenanceId) where.maintenanceRequestId = maintenanceId;

      const uploadedBy = queryString(req.query.uploadedBy);
      if (uploadedBy) where.uploadedById = uploadedBy;

      const folderId = queryString(req.query.folderId);
      if (folderId) where.folderId = folderId;

      const tags = parseTags(req.query.tags);
      if (tags.length > 0) where.tags = { hasSome: tags };

      const permissions = queryString(req.query.permissions);
      if (permissions === 'shared') {
        where.Shares = { some: {} };
      } else if (permissions === 'private') {
        where.Shares = { none: {} };
      }

      const sharedWith = queryString(req.query.sharedWith);
      if (sharedWith) where.Shares = { some: { userId: sharedWith } };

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

  /** GET /api/documents/search?q=... — same library, ranked top-level search. */
  async searchDocuments(req: Request, res: Response): Promise<Response> {
    const query = queryString(req.query.q) ?? queryString(req.query.search);
    req.query = { ...req.query, search: query } as Request['query'];
    // The router hands us a bare function reference, so `this` is not the
    // controller instance here; delegate through a fresh instance instead.
    return new DocumentController().listDocuments(req, res);
  }

  /**
   * POST /api/documents/upload (multipart)
   *
   * Stores the file under DOCUMENT_DIR, writes the row and its first version
   * snapshot. A tenantId without a leaseId is resolved to that tenant's active
   * lease so the document is actually visible in the tenant's lease view.
   */
  async uploadDocument(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may upload documents' });
    }

    const file = (req as Request & { file?: Express.Multer.File }).file;
    if (!file) {
      return res.status(400).json({ error: 'file is required' });
    }

    try {
      const name = queryString(req.body?.name) ?? file.originalname;
      const description = queryString(req.body?.description);
      const rentalId = queryString(req.body?.propertyId);
      let leaseId = queryString(req.body?.leaseId);
      const maintenanceId = queryString(req.body?.maintenanceId);
      const folderId = queryString(req.body?.folderId);
      const tags = parseTags(req.body?.tags);

      if (folderId) {
        const folder = await prisma.documentFolder.findUnique({ where: { id: folderId } });
        if (!folder) {
          return res.status(404).json({ error: 'Folder not found' });
        }
      }
      if (rentalId) {
        const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
        if (!rental) {
          return res.status(404).json({ error: 'Property not found' });
        }
      }
      if (leaseId) {
        const lease = await prisma.lease.findUnique({ where: { id: leaseId } });
        if (!lease) {
          return res.status(404).json({ error: 'Lease not found' });
        }
      } else {
        const tenantId = queryString(req.body?.tenantId);
        if (tenantId) {
          const lease = await prisma.lease.findFirst({
            where: { tenantId, status: 'ACTIVE' },
            orderBy: { startDate: 'desc' },
          });
          if (!lease) {
            return res.status(400).json({ error: 'That tenant has no active lease to attach the document to' });
          }
          leaseId = lease.id;
        }
      }
      if (maintenanceId) {
        const request = await prisma.maintenanceRequest.findUnique({ where: { id: maintenanceId } });
        if (!request) {
          return res.status(404).json({ error: 'Maintenance request not found' });
        }
      }

      const requestedType = queryString(req.body?.type)?.toUpperCase();
      const type =
        requestedType && (Object.values(DocumentType) as string[]).includes(requestedType)
          ? (requestedType as DocumentType)
          : inferType(name, file.mimetype);

      const url = await storeFile(file.buffer, file.originalname || name);

      const document = await prisma.document.create({
        data: {
          name,
          description: description ?? null,
          type,
          url,
          size: file.size,
          mimeType: file.mimetype ?? null,
          rentalId: rentalId ?? null,
          leaseId: leaseId ?? null,
          maintenanceRequestId: maintenanceId ?? null,
          folderId: folderId ?? null,
          tags,
          uploadedById: req.user!.id,
          Versions: {
            create: {
              version: 1,
              url,
              size: file.size,
              mimeType: file.mimetype ?? null,
              uploadedById: req.user!.id,
            },
          },
        },
        include: DOCUMENT_INCLUDE,
      });

      return res.status(201).json(mapDocument(document));
    } catch (error) {
      console.error('Failed to upload document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to upload document' });
    }
  }

  /** PUT /api/documents/:id — rename, edit description, replace tags. */
  async updateDocument(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may edit documents' });
    }

    const { id } = req.params;
    const data: Prisma.DocumentUpdateInput = {};
    const name = queryString(req.body?.name);
    if (name) data.name = name;
    if (typeof req.body?.description === 'string') {
      data.description = req.body.description.trim() || null;
    }
    if (req.body?.tags !== undefined) {
      data.tags = parseTags(req.body.tags);
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Nothing to update: send name, description or tags' });
    }

    try {
      const document = await prisma.document.update({ where: { id }, data, include: DOCUMENT_INCLUDE });
      return res.status(200).json(mapDocument(document));
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Document not found' });
      }
      console.error('Failed to update document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to update document' });
    }
  }

  /** DELETE /api/documents/:id — row plus stored bytes. */
  async deleteDocument(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may delete documents' });
    }

    const { id } = req.params;
    try {
      const document = await prisma.document.delete({ where: { id } });
      await removeFile(document.url);
      return res.status(200).json({ success: true, id });
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Document not found' });
      }
      console.error('Failed to delete document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to delete document' });
    }
  }

  /** GET /api/documents/:id/download — streams the stored bytes. */
  async downloadDocument(req: Request, res: Response): Promise<Response> {
    const { id } = req.params;
    const document = await prisma.document.findUnique({ where: { id } });
    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    if (!document.url.startsWith(DOCUMENT_URL_PREFIX)) {
      // Cloud-stored rows (cdnUrl or an S3 key) are not streamed by this
      // handler; redirect so the browser can follow the pre-signed location.
      res.redirect(document.cdnUrl ?? document.url);
      return res;
    }

    const fileName = path.basename(document.url);
    if (fileName !== document.url.slice(DOCUMENT_URL_PREFIX.length)) {
      return res.status(404).json({ error: 'Document content not found' });
    }

    const filePath = path.join(DOCUMENT_DIR, fileName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Document content not found' });
    }

    const safeName = document.name.replace(/["\r\n]/g, '');
    res.setHeader('Content-Type', document.mimeType ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.sendFile(filePath);
    return res;
  }

  /** PUT /api/documents/:id/move { folderId } */
  async moveDocument(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may move documents' });
    }

    const { id } = req.params;
    const folderId = req.body?.folderId ?? null;
    if (folderId !== null && typeof folderId !== 'string') {
      return res.status(400).json({ error: 'folderId must be a string or null' });
    }
    if (folderId) {
      const folder = await prisma.documentFolder.findUnique({ where: { id: folderId } });
      if (!folder) {
        return res.status(404).json({ error: 'Folder not found' });
      }
    }

    try {
      const document = await prisma.document.update({
        where: { id },
        data: { folderId },
        include: DOCUMENT_INCLUDE,
      });
      return res.status(200).json(mapDocument(document));
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Document not found' });
      }
      console.error('Failed to move document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to move document' });
    }
  }

  /** PUT /api/documents/:id/tags { tags } */
  async setTags(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may tag documents' });
    }

    const { id } = req.params;
    if (req.body?.tags === undefined) {
      return res.status(400).json({ error: 'tags is required' });
    }

    try {
      const document = await prisma.document.update({
        where: { id },
        data: { tags: parseTags(req.body.tags) },
        include: DOCUMENT_INCLUDE,
      });
      return res.status(200).json(mapDocument(document));
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Document not found' });
      }
      console.error('Failed to tag document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to tag document' });
    }
  }

  /** POST /api/documents/:id/share { userIds } — replaces the grant list. */
  async shareDocument(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may share documents' });
    }

    const { id } = req.params;
    const raw = req.body?.userIds;
    if (!Array.isArray(raw) || raw.some((value) => typeof value !== 'string')) {
      return res.status(400).json({ error: 'userIds must be an array of user ids' });
    }
    const userIds = Array.from(new Set(raw as string[]));

    const document = await prisma.document.findUnique({ where: { id } });
    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    if (userIds.length > 0) {
      const users = await prisma.user.count({ where: { id: { in: userIds } } });
      if (users !== userIds.length) {
        return res.status(400).json({ error: UNKNOWN_USER });
      }
    }

    try {
      await prisma.$transaction([
        prisma.documentShare.deleteMany({ where: { documentId: id } }),
        prisma.documentShare.createMany({
          data: userIds.map((userId) => ({ documentId: id, userId, sharedById: req.user!.id })),
        }),
      ]);
      const updated = await prisma.document.findUniqueOrThrow({ where: { id }, include: DOCUMENT_INCLUDE });
      return res.status(200).json(mapDocument(updated));
    } catch (error) {
      console.error('Failed to share document', error);
      return res.status(500).json({ status: 'error', message: 'Failed to share document' });
    }
  }

  /** GET /api/documents/:id/versions — newest first. */
  async listVersions(req: Request, res: Response): Promise<Response> {
    const { id } = req.params;
    const document = await prisma.document.findUnique({ where: { id }, select: { id: true } });
    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const versions = await prisma.documentVersion.findMany({
      where: { documentId: id },
      orderBy: { version: 'desc' },
      include: { UploadedBy: { select: { firstName: true, lastName: true, email: true } } },
    });
    return res.status(200).json(versions.map((version) => ({ ...mapVersion(version), documentId: id })));
  }

  /** PUT /api/documents/bulk/move { documentIds, folderId } */
  async bulkMove(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may move documents' });
    }

    const ids = readDocumentIds(req);
    if (!ids) {
      return res.status(400).json({ error: 'documentIds must be a non-empty array of ids' });
    }

    const folderId = req.body?.folderId ?? null;
    if (folderId !== null && typeof folderId !== 'string') {
      return res.status(400).json({ error: 'folderId must be a string or null' });
    }
    if (folderId) {
      const folder = await prisma.documentFolder.findUnique({ where: { id: folderId } });
      if (!folder) {
        return res.status(404).json({ error: 'Folder not found' });
      }
    }

    await prisma.document.updateMany({ where: { id: { in: ids } }, data: { folderId } });
    const documents = await prisma.document.findMany({ where: { id: { in: ids } }, include: DOCUMENT_INCLUDE });
    return res.status(200).json(documents.map(mapDocument));
  }

  /** PUT /api/documents/bulk/tags { documentIds, tags } */
  async bulkTags(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may tag documents' });
    }

    const ids = readDocumentIds(req);
    if (!ids) {
      return res.status(400).json({ error: 'documentIds must be a non-empty array of ids' });
    }
    const tags = parseTags(req.body?.tags);

    await prisma.document.updateMany({ where: { id: { in: ids } }, data: { tags } });
    const documents = await prisma.document.findMany({ where: { id: { in: ids } }, include: DOCUMENT_INCLUDE });
    return res.status(200).json(documents.map(mapDocument));
  }

  /** DELETE /api/documents/bulk?ids=a,b */
  async bulkDelete(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may delete documents' });
    }

    const ids = queryString(req.query.ids)?.split(',').map((id) => id.trim()).filter(Boolean) ?? [];
    if (ids.length === 0) {
      return res.status(400).json({ error: 'ids must list at least one document id' });
    }

    const documents = await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, url: true } });
    await prisma.document.deleteMany({ where: { id: { in: ids } } });
    await Promise.all(documents.map((document) => removeFile(document.url)));
    return res.status(200).json({ success: true, deleted: documents.length });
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
