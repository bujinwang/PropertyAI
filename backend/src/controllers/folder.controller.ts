import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { isOperator } from '../utils/rentalAccess';
import { queryString } from '../utils/listQuery';

function mapFolder(folder: {
  id: string;
  name: string;
  parentId: string | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  CreatedBy?: { firstName: string; lastName: string; email: string };
  _count?: { Documents: number };
}) {
  const createdByName = folder.CreatedBy
    ? `${folder.CreatedBy.firstName} ${folder.CreatedBy.lastName}`.trim() || folder.CreatedBy.email
    : undefined;
  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    createdBy: folder.createdById,
    createdByName,
    documentCount: folder._count?.Documents ?? 0,
    createdAt: folder.createdAt.toISOString(),
    updatedAt: folder.updatedAt.toISOString(),
  };
}

const FOLDER_INCLUDE = {
  CreatedBy: { select: { firstName: true, lastName: true, email: true } },
  _count: { select: { Documents: true } },
} as const;

class FolderController {
  /** GET /api/folders */
  async listFolders(_req: Request, res: Response): Promise<Response> {
    const folders = await prisma.documentFolder.findMany({
      include: FOLDER_INCLUDE,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return res.status(200).json(folders.map(mapFolder));
  }

  /** POST /api/folders { name, parentId? } */
  async createFolder(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may create folders' });
    }

    const name = queryString(req.body?.name);
    if (!name) {
      return res.status(400).json({ error: 'name is required' });
    }

    const parentId = queryString(req.body?.parentId) ?? null;
    if (parentId) {
      const parent = await prisma.documentFolder.findUnique({ where: { id: parentId } });
      if (!parent) {
        return res.status(404).json({ error: 'Parent folder not found' });
      }
    }

    try {
      const folder = await prisma.documentFolder.create({
        data: { name, parentId, createdById: req.user!.id },
        include: FOLDER_INCLUDE,
      });
      return res.status(201).json(mapFolder(folder));
    } catch (error) {
      console.error('Failed to create folder', error);
      return res.status(500).json({ status: 'error', message: 'Failed to create folder' });
    }
  }

  /** PUT /api/folders/:id { name?, parentId? } */
  async updateFolder(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may edit folders' });
    }

    const { id } = req.params;
    const data: Prisma.DocumentFolderUpdateInput = {};
    const name = queryString(req.body?.name);
    if (name) data.name = name;

    if (req.body?.parentId !== undefined) {
      const parentId = req.body.parentId === null ? null : queryString(req.body.parentId);
      if (parentId === id) {
        return res.status(400).json({ error: 'A folder cannot be its own parent' });
      }
      if (parentId) {
        const parent = await prisma.documentFolder.findUnique({ where: { id: parentId } });
        if (!parent) {
          return res.status(404).json({ error: 'Parent folder not found' });
        }
      }
      data.Parent = parentId ? { connect: { id: parentId } } : { disconnect: true };
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Nothing to update: send name or parentId' });
    }

    try {
      const folder = await prisma.documentFolder.update({ where: { id }, data, include: FOLDER_INCLUDE });
      return res.status(200).json(mapFolder(folder));
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Folder not found' });
      }
      console.error('Failed to update folder', error);
      return res.status(500).json({ status: 'error', message: 'Failed to update folder' });
    }
  }

  /** DELETE /api/folders/:id — subfolders cascade, documents fall back to root. */
  async deleteFolder(req: Request, res: Response): Promise<Response> {
    if (!isOperator(req)) {
      return res.status(403).json({ error: 'Only property managers may delete folders' });
    }

    const { id } = req.params;
    try {
      await prisma.documentFolder.delete({ where: { id } });
      return res.status(200).json({ success: true, id });
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2025') {
        return res.status(404).json({ error: 'Folder not found' });
      }
      console.error('Failed to delete folder', error);
      return res.status(500).json({ status: 'error', message: 'Failed to delete folder' });
    }
  }
}

export default new FolderController();
