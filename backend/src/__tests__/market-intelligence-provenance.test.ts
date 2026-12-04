/**
 * The market-intelligence router returns invented numbers. That is tolerated
 * only because its provenance is machine-readable: an X-Data-Provenance header
 * on every route and a dataProvenance field on the object-shaped bodies.
 *
 * These tests exist so the marker cannot quietly disappear. If someone deletes
 * the header middleware because "the UI doesn't need it", a client loses its
 * only way to tell a placeholder from an observation.
 */
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../app';
import { prisma } from '../config/database';
import { resetDatabase } from './testDb';

describe('market-intelligence placeholder provenance', () => {
  let server: any;
  let token: string;

  beforeAll(async () => {
    server = app.listen(0);
    await resetDatabase(prisma);
    const admin = await prisma.user.create({
      data: {
        email: 'mi-provenance@example.com',
        password: 'hashed',
        firstName: 'MI',
        lastName: 'Admin',
        role: 'ADMIN',
      },
    });
    token = jwt.sign({ id: admin.id, role: admin.role }, process.env.JWT_SECRET as string, {
      expiresIn: '1h',
    });
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
    server.close();
  });

  it('marks every response with the placeholder header', async () => {
    const res = await request(server)
      .get('/api/market-intelligence')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers['x-data-provenance']).toBe('SYNTHETIC_DEMO');
    expect(res.headers['x-data-provenance-note']).toMatch(/not market data/i);
  });

  it('marks the depreciation and the successor route for clients', async () => {
    const res = await request(server)
      .get('/api/market-intelligence/summary')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers['deprecation']).toBe('true');
    expect(res.headers['link']).toContain('market-analysis');
  });

  it('puts the provenance in the object body, not only the header', async () => {
    const res = await request(server)
      .get('/api/market-intelligence/summary')
      .set('Authorization', `Bearer ${token}`);

    expect(res.body.dataProvenance).toBe('SYNTHETIC_DEMO');
    expect(res.body.dataProvenanceNote).toMatch(/do not use for pricing/i);
  });

  it('keeps array-shaped routes honest through the header', async () => {
    const res = await request(server)
      .get('/api/market-intelligence/competitors')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.headers['x-data-provenance']).toBe('SYNTHETIC_DEMO');
  });

  it('still requires authentication', async () => {
    const res = await request(server).get('/api/market-intelligence');
    expect(res.status).toBe(401);
  });
});
