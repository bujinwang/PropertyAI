import { Request, Response } from 'express';
import { LeaseStatus, UserRole } from '@prisma/client';
import { prisma } from '../config/database';

/**
 * Tenancy for the emergency-response surface.
 *
 * The Rental row is the tenancy boundary. A caller may operate on a rental when
 * they are a manager/owner/creator, an ADMIN, or a TENANT holding a lease on it.
 * Write capability is narrower: only ADMIN or the rental's manager/owner may
 * create/update/delete configuration and alerts; tenants may read alerts, post
 * chat messages, and file reports recorded under their own identity.
 *
 * Every handler goes through this module — no handler trusts a rentalId supplied
 * in the request body without checking it here.
 */

type Caller = { id: string; role?: string };

const OPERATOR_ROLES: string[] = [UserRole.ADMIN, UserRole.PROPERTY_MANAGER, UserRole.OWNER];

export function caller(req: Request): Caller | undefined {
  const user = req.user as Caller | undefined;
  return user?.id ? { id: user.id, role: user.role } : undefined;
}

export function isOperator(user?: Caller): boolean {
  return !!user && !!user.role && OPERATOR_ROLES.includes(user.role);
}

/** True when the caller is linked to the rental as manager, owner, creator, or lessee. */
export async function canAccessRental(user: Caller | undefined, rentalId: string): Promise<boolean> {
  if (!user) return false;
  // Admins are platform operators: they may read and write any rental's
  // emergency records. Manager/owner/creator access is checked below.
  if (user.role === UserRole.ADMIN) {
    return !!(await prisma.rental.findUnique({ where: { id: rentalId }, select: { id: true } }));
  }
  if (isOperator(user)) {
    // A manager/owner who is not linked to this rental falls through to the
    // lease check below: they may still read a rental they personally lease.
    const owned = await prisma.rental.findFirst({
      where: {
        id: rentalId,
        OR: [{ managerId: user.id }, { ownerId: user.id }, { createdById: user.id }],
      },
      select: { id: true },
    });
    if (owned) return true;
  } else {
    // A rental creator of any role (including USER) may access what they created.
    const created = await prisma.rental.findFirst({
      where: { id: rentalId, createdById: user.id },
      select: { id: true },
    });
    if (created) return true;
  }
  // Former tenants must not retain emergency access: require an active lease
  // whose term covers today.
  const now = new Date();
  const lease = await prisma.lease.findFirst({
    where: {
      rentalId,
      tenantId: user.id,
      status: LeaseStatus.ACTIVE,
      startDate: { lte: now },
      endDate: { gte: now },
    },
    select: { id: true },
  });
  return !!lease;
}

/** Require write capability. Returns false after sending 401/403/404. */
export async function requireRentalWrite(req: Request, res: Response, rentalId: string): Promise<boolean> {
  const user = caller(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return false;
  }
  if (!isOperator(user)) {
    res.status(403).json({ error: 'Insufficient permissions' });
    return false;
  }
  if (!(await canAccessRental(user, rentalId))) {
    // 404 rather than 403 avoids confirming another landlord's rental exists.
    res.status(404).json({ error: 'Rental not found' });
    return false;
  }
  return true;
}

/** Require read capability. Returns false after sending 401/404. */
export async function requireRentalRead(req: Request, res: Response, rentalId: string): Promise<boolean> {
  const user = caller(req);
  if (!user) {
    res.status(401).json({ error: 'Not authenticated' });
    return false;
  }
  if (!(await canAccessRental(user, rentalId))) {
    res.status(404).json({ error: 'Rental not found' });
    return false;
  }
  return true;
}

export const forbidden = (res: Response) =>
  res.status(403).json({ error: 'Insufficient permissions' });

export const notFound = (res: Response, what = 'Resource') =>
  res.status(404).json({ error: what + ' not found' });

export function badRequest(res: Response, message: string) {
  return res.status(400).json({ error: message });
}

/** Parse a comma-separated query filter into an array of trimmed strings. */
export function listQuery(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value.split(',').map((v) => v.trim()).filter(Boolean);
}
