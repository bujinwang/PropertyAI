import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { PrismaClient } from '@prisma/client';
import app from '../app';
import { resetDatabase } from './testDb';

const prisma = new PrismaClient();

/**
 * Dashboard document library write path: upload, rename, tags, move, share,
 * versions, download, bulk actions and folder CRUD.
 *
 * The read path (listing/filtering) is pinned by dashboard-endpoints.test.ts;
 * this file pins the mutations the Documents page issues.
 */
describe('Dashboard document library', () => {
  let server: http.Server;
  const base = Date.now();

  let managerId: string;
  let managerToken: string;
  let tenantId: string;
  let tenantToken: string;
  let rentalId: string;
  let leaseId: string;
  let folderId: string;

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    await resetDatabase(prisma);

    const manager = await prisma.user.create({
      data: {
        email: 'docs-manager@example.com',
        password: 'password123',
        firstName: 'Morgan',
        lastName: 'Manager',
        role: 'PROPERTY_MANAGER',
      },
    });
    managerId = manager.id;
    managerToken = jwt.sign({ id: managerId, role: 'PROPERTY_MANAGER' }, process.env.JWT_SECRET || 'secret');

    const tenant = await prisma.user.create({
      data: {
        email: 'docs-tenant@example.com',
        password: 'password123',
        firstName: 'Tara',
        lastName: 'Tenant',
        role: 'TENANT',
      },
    });
    tenantId = tenant.id;
    tenantToken = jwt.sign({ id: tenantId, role: 'TENANT' }, process.env.JWT_SECRET || 'secret');

    const rental = await prisma.rental.create({
      data: {
        title: 'Archive Arms',
        address: '9 Filing Street',
        city: 'Testville',
        state: 'TS',
        zipCode: '12345',
        country: 'USA',
        propertyType: 'APARTMENT',
        unitNumber: 'D-1',
        size: 640,
        bedrooms: 1,
        bathrooms: 1,
        rent: 1400,
        deposit: 1400,
        isAvailable: false,
        status: 'ACTIVE',
        slug: `docs-${base}`,
        managerId,
        ownerId: managerId,
        createdById: managerId,
      },
    });
    rentalId = rental.id;

    const lease = await prisma.lease.create({
      data: {
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        rentAmount: 1400,
        securityDeposit: 1400,
        status: 'ACTIVE',
        rentalId,
        tenantId,
      },
    });
    leaseId = lease.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await prisma.$disconnect();
  });

  const authed = (method: 'get' | 'post' | 'put' | 'delete', path: string) =>
    request(server)[method](path).set('Authorization', `Bearer ${managerToken}`);

  let documentId: string;

  it('uploads a file, stores a version snapshot and derives permissions', async () => {
    const response = await authed('post', '/api/documents/upload')
      .field('name', 'Tenant Lease 2026')
      .field('description', 'Signed copy')
      .field('leaseId', leaseId)
      .field('tags', JSON.stringify(['lease', 'signed']))
      .attach('file', Buffer.from('lease body'), { filename: 'lease.txt', contentType: 'text/plain' })
      .expect(201);

    documentId = response.body.id;
    expect(response.body).toMatchObject({
      name: 'Tenant Lease 2026',
      description: 'Signed copy',
      leaseId,
      tenantId,
      tags: ['lease', 'signed'],
      sharedWith: [],
      permissions: 'private',
      version: 1,
      fileSize: 10,
    });
    expect(response.body.fileUrl).toMatch(/^\/uploads\/documents\/[0-9a-f-]+\.txt$/);

    const versions = await prisma.documentVersion.findMany({ where: { documentId } });
    expect(versions).toHaveLength(1);
    expect(versions[0].version).toBe(1);
  });

  it('resolves a tenantId to the tenant active lease', async () => {
    const response = await authed('post', '/api/documents/upload')
      .field('name', 'Tenant Attachment')
      .field('tenantId', tenantId)
      .attach('file', Buffer.from('x'), { filename: 'x.txt', contentType: 'text/plain' })
      .expect(201);

    expect(response.body.leaseId).toBe(leaseId);
    expect(response.body.tenantId).toBe(tenantId);
  });

  it('rejects an upload for a tenant without an active lease, and non-operators', async () => {
    await authed('post', '/api/documents/upload')
      .field('name', 'Orphan')
      .field('tenantId', managerId)
      .attach('file', Buffer.from('x'), { filename: 'x.txt', contentType: 'text/plain' })
      .expect(400);

    await request(server)
      .post('/api/documents/upload')
      .set('Authorization', `Bearer ${tenantToken}`)
      .field('name', 'Sneaky')
      .attach('file', Buffer.from('x'), { filename: 'x.txt', contentType: 'text/plain' })
      .expect(403);
  });

  it('renames, retags and moves a document', async () => {
    const created = await authed('post', '/api/folders').send({ name: 'Leases' }).expect(201);
    folderId = created.body.id;

    const renamed = await authed('put', `/api/documents/${documentId}`)
      .send({ name: '2026 Lease Agreement', description: '' })
      .expect(200);
    expect(renamed.body.name).toBe('2026 Lease Agreement');
    expect(renamed.body.description).toBeUndefined();

    const tagged = await authed('put', `/api/documents/${documentId}/tags`)
      .send({ tags: ['lease', '2026'] })
      .expect(200);
    expect(tagged.body.tags).toEqual(['lease', '2026']);

    const moved = await authed('put', `/api/documents/${documentId}/move`)
      .send({ folderId })
      .expect(200);
    expect(moved.body.folderId).toBe(folderId);
    expect(moved.body.folderName).toBe('Leases');

    await authed('put', `/api/documents/${documentId}/move`)
      .send({ folderId: 'does-not-exist' })
      .expect(404);
  });

  it('shares with users and projects the derived permissions', async () => {
    const shared = await authed('post', `/api/documents/${documentId}/share`)
      .send({ userIds: [tenantId] })
      .expect(200);
    expect(shared.body.permissions).toBe('shared');
    expect(shared.body.sharedWith).toEqual([tenantId]);
    expect(shared.body.sharedWithNames).toEqual(['Tara Tenant']);

    await authed('post', `/api/documents/${documentId}/share`)
      .send({ userIds: ['unknown-user'] })
      .expect(400);

    const unshared = await authed('post', `/api/documents/${documentId}/share`)
      .send({ userIds: [] })
      .expect(200);
    expect(unshared.body.permissions).toBe('private');
    expect(unshared.body.sharedWith).toEqual([]);
  });

  it('returns the version history newest first', async () => {
    const response = await authed('get', `/api/documents/${documentId}/versions`).expect(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({ version: 1, fileSize: 10, documentId });
  });

  it('downloads the stored bytes', async () => {
    const response = await authed('get', `/api/documents/${documentId}/download`).expect(200);
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.text ?? response.body.toString()).toContain('lease body');
  });

  it('searches by tag and name', async () => {
    const byTag = await authed('get', '/api/documents/search?q=lease').expect(200);
    expect(byTag.body.data.length).toBeGreaterThanOrEqual(1);

    const byFilter = await authed('get', `/api/documents?tags=2026`).expect(200);
    expect(byFilter.body.data.map((doc: { id: string }) => doc.id)).toContain(documentId);
  });

  it('bulk-moves, tags and deletes', async () => {
    const second = await authed('post', '/api/documents/upload')
      .field('name', 'Second Doc')
      .field('leaseId', leaseId)
      .attach('file', Buffer.from('abc'), { filename: 'second.txt', contentType: 'text/plain' })
      .expect(201);

    const moved = await authed('put', '/api/documents/bulk/move')
      .send({ documentIds: [documentId, second.body.id], folderId })
      .expect(200);
    expect(moved.body).toHaveLength(2);

    const tagged = await authed('put', '/api/documents/bulk/tags')
      .send({ documentIds: [documentId, second.body.id], tags: ['bulk'] })
      .expect(200);
    expect(tagged.body.every((doc: { tags: string[] }) => doc.tags[0] === 'bulk')).toBe(true);

    await authed('delete', `/api/documents/bulk?ids=${second.body.id}`).expect(200);
    await authed('get', `/api/documents/${second.body.id}/versions`).expect(404);
  });

  it('rejects bulk calls with no ids and non-operator writes', async () => {
    await authed('put', '/api/documents/bulk/move').send({ documentIds: [] }).expect(400);
    await request(server)
      .delete(`/api/documents/${documentId}`)
      .set('Authorization', `Bearer ${tenantToken}`)
      .expect(403);
  });

  it('creates, lists, renames and deletes folders', async () => {
    const listed = await authed('get', '/api/folders').expect(200);
    expect(listed.body.map((folder: { name: string }) => folder.name)).toContain('Leases');

    const child = await authed('post', '/api/folders').send({ name: '2026', parentId: folderId }).expect(201);
    expect(child.body.parentId).toBe(folderId);

    const renamed = await authed('put', `/api/folders/${child.body.id}`).send({ name: '2026 signed' }).expect(200);
    expect(renamed.body.name).toBe('2026 signed');

    await authed('delete', `/api/folders/${child.body.id}`).expect(200);
    await authed('put', `/api/folders/${child.body.id}`).send({ name: 'gone' }).expect(404);
  });

  it('deletes the document and its stored file', async () => {
    const stored = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    await authed('delete', `/api/documents/${documentId}`).expect(200);

    await authed('get', `/api/documents/${documentId}/versions`).expect(404);
    const { existsSync } = await import('fs');
    const { join } = await import('path');
    const file = join(__dirname, '../../uploads/documents', stored.url.split('/').pop() as string);
    expect(existsSync(file)).toBe(false);
  });
});
