import { Request, Response } from 'express';
import { Prisma, PrismaClient } from '@prisma/client';
import { clampInt, parsePage, queryString } from '../utils/listQuery';
import { isOperator } from '../utils/rentalAccess';

const prisma = new PrismaClient();

/**
 * Fields the dashboard's Tenant table consumes, and nothing else.
 *
 * SECURITY: the raw `User` row also carries `password`, `mfaSecret`,
 * `refreshToken` and `passwordResetToken`. Returning the row directly (as this
 * handler used to) handed those secrets to any authenticated caller, so the
 * projection is an explicit allow-list: adding a column to the schema must not
 * silently start publishing it.
 */
const TENANT_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
  Lease: {
    where: { status: 'ACTIVE' },
    orderBy: { startDate: 'desc' },
    take: 1,
    select: { id: true, rentalId: true, startDate: true, endDate: true },
  },
} satisfies Prisma.UserSelect;

type TenantRow = Prisma.UserGetPayload<{ select: typeof TENANT_SELECT }>;

/**
 * Lease dates are calendar dates, not instants. Serialising them as ISO
 * datetimes makes a browser west of UTC render the previous day (a lease that
 * starts 2023-06-01 showed as 5/31 under MDT), so the projection is date-only
 * and the dashboard parses it at local midnight.
 */
function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Project a user row into the dashboard's `Tenant` shape. */
function toTenant(user: TenantRow) {
  const lease = user.Lease[0];
  return {
    id: user.id,
    // The dashboard renders a single `name`; the schema stores two parts.
    name: `${user.firstName} ${user.lastName}`.trim() || user.email,
    email: user.email,
    phone: user.phone,
    // A tenant with no active lease is "pending" for the dashboard's purposes:
    // it has no start date to show and is not yet occupying a unit.
    status: lease ? 'active' : 'pending',
    leaseId: lease?.id ?? null,
    leaseStart: lease ? dateOnly(lease.startDate) : null,
    leaseEnd: lease ? dateOnly(lease.endDate) : null,
    unitId: lease?.rentalId ?? null,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

class TenantController {
  /**
   * GET /api/tenants?page&limit&search
   *
   * Operator-only: residents must not enumerate other residents. Before this
   * guard existed any authenticated tenant could list every tenant record —
   * including password hashes.
   */
  async getAllTenants(req: Request, res: Response) {
    try {
      if (!isOperator(req)) {
        return res.status(403).json({ error: 'Only property managers may list tenants' });
      }

      const page = parsePage(req.query.page);
      const limit = clampInt(req.query.limit, 10, 1, 100);
      const search = queryString(req.query.search);

      const where: Prisma.UserWhereInput = { role: 'TENANT' };
      if (search) {
        where.OR = [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
        ];
      }

      const [total, tenants] = await Promise.all([
        prisma.user.count({ where }),
        prisma.user.findMany({
          where,
          select: TENANT_SELECT,
          orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);

      return res.status(200).json({ data: tenants.map(toTenant), total });
    } catch (error: any) {
      return res.status(500).json({ error: error.message });
    }
  }

  async searchTenants(req: Request, res: Response) {
    try {
      const { q } = req.query;

      if (!q || typeof q !== 'string') {
        return res.status(400).json({ error: 'Search query is required' });
      }

      const searchQuery = q.toLowerCase();

      // Search tenants with their current lease and property information
      const tenants = await prisma.user.findMany({
        where: {
          role: 'TENANT',
          OR: [
            {
              firstName: {
                contains: searchQuery,
                mode: 'insensitive'
              }
            },
            {
              lastName: {
                contains: searchQuery,
                mode: 'insensitive'
              }
            },
            {
              email: {
                contains: searchQuery,
                mode: 'insensitive'
              }
            }
          ]
        },
        // Explicit select: this response is projected below, and the raw row
        // carries password / MFA / reset-token columns that must not be fetched
        // and then accidentally spread into a payload.
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          Lease: {
            where: {
              status: 'ACTIVE'
            },
            select: {
              id: true,
              startDate: true,
              endDate: true,
              Rental: {
                select: {
                  address: true,
                  city: true,
                  state: true,
                  zipCode: true
                }
              }
            },
            orderBy: {
              startDate: 'desc'
            },
            take: 1
          }
        },
        take: 20 // Limit results for performance
      });

      // Transform the data to match the expected interface
      const searchResults = tenants.map(tenant => {
        const currentLease = tenant.Lease[0];
        return {
          id: tenant.id,
          firstName: tenant.firstName,
          lastName: tenant.lastName,
          email: tenant.email,
          property: currentLease ? {
            address: `${currentLease.Rental.address}, ${currentLease.Rental.city}, ${currentLease.Rental.state} ${currentLease.Rental.zipCode}`,
            unit: 'N/A' // Unit info not available in current schema
          } : {
            address: 'No active lease',
            unit: 'N/A'
          },
          currentLease: currentLease ? {
            id: currentLease.id,
            startDate: currentLease.startDate.toISOString(),
            endDate: currentLease.endDate.toISOString()
          } : undefined
        };
      });

      res.status(200).json({
        tenants: searchResults,
        total: searchResults.length
      });
    } catch (error: any) {
      console.error('Error searching tenants:', error);
      res.status(500).json({ error: error.message });
    }
  }
}

export default new TenantController();
