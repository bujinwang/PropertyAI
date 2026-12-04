import { NextFunction, Request, Response } from 'express';
import { UserRole } from '@prisma/client';
import { prisma } from '../config/database';

/**
 * Rental tenancy for the Phase 1 compliance surface.
 *
 * THE GAP THIS CLOSES
 * -------------------
 * `compliance.routes.ts` mounts `authMiddleware.protect`, which authenticates
 * but never authorizes. Every handler below therefore trusted the `rentalId`
 * (or a criteria/flag/notice/application id that leads to one) supplied by the
 * caller: any authenticated user could publish screening criteria for any
 * rental, read any rental's fair-housing audit trail, run scans, resolve flags,
 * or read another applicant's adverse-action notices.
 *
 * WHAT "ACCESS" MEANS HERE
 * ------------------------
 * A rental is operated by its manager, owned by its owner, and was created by
 * someone (all three columns are required on Rental). ADMIN is the platform
 * operator. Anyone else has no business reading or writing compliance records
 * for that rental. A tenant is NOT granted access merely by being a tenant:
 * the only tenant-facing compliance read is their OWN adverse-action notices,
 * which `requireNoticeAccess` grants by applicantId.
 *
 * Resolver contract (mirrors `RentalIdResolver`):
 *   - `undefined` — the request carries no identifier at all. `requireRentalAccess`
 *     answers 400 `rentalId is required` (a client mistake, never a 500).
 *   - `null` — an identifier was supplied but the referenced row is gone (or it
 *     no longer links to a rental). The middleware answers 404, matching the
 *     controllers' own "not found" contract instead of turning a stale id into
 *     a 400.
 *   - a string — a rental id to load; a missing rental is also 404.
 */

export type RentalIdResolver = (req: Request) => Promise<string | null | undefined>;

interface RentalTenancy {
  managerId: string;
  ownerId: string;
  createdById: string;
}

const ACCESS_DENIED_MESSAGE = 'You do not have access to this rental';

/**
 * First non-empty string among the candidate values. Query/param/body values
 * are `unknown` on purpose: a resolver must never treat a parsed object, an
 * array of query values, or a number as a valid id.
 */
function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value;
    }
  }
  return undefined;
}

function canAccessRental(user: Express.User, rental: RentalTenancy): boolean {
  return (
    user.role === UserRole.ADMIN ||
    rental.managerId === user.id ||
    rental.ownerId === user.id ||
    rental.createdById === user.id
  );
}

/**
 * Express middleware factory: derive a rental id from the request, load the
 * rental, then allow ADMIN / manager / owner / creator.
 *
 * Responses:
 *   401 { success: false, message: 'Not authorized' }            — no req.user
 *   400 { success: false, message: 'rentalId is required' }      — no identifier
 *   404 { success: false, message: 'Resource not found' }        — stale id
 *   404 { success: false, message: 'Rental not found' }          — orphan rental
 *   403 { success: false, message: 'You do not have access …' }  — non-tenant
 */
export function requireRentalAccess(resolve: RentalIdResolver) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = req.user;
      if (!user) {
        res.status(401).json({ success: false, message: 'Not authorized' });
        return;
      }

      const rentalId = await resolve(req);

      // No identifier in the request at all: the caller sent nothing to scope
      // the operation to, so this is a 400 rather than an authorization result.
      if (rentalId === undefined) {
        res.status(400).json({ success: false, message: 'rentalId is required' });
        return;
      }

      // The identifier was supplied but the row it names is gone. Surface the
      // resource's own 404 instead of blaming the caller's request shape.
      if (rentalId === null) {
        res.status(404).json({ success: false, message: 'Resource not found' });
        return;
      }

      const rental = await prisma.rental.findUnique({
        where: { id: rentalId },
        select: { managerId: true, ownerId: true, createdById: true },
      });

      if (!rental) {
        res.status(404).json({ success: false, message: 'Rental not found' });
        return;
      }

      if (!canAccessRental(user, rental)) {
        res.status(403).json({ success: false, message: ACCESS_DENIED_MESSAGE });
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

// ---------------------------------------------------------------------------
// Resolvers used by the compliance routes.
// ---------------------------------------------------------------------------

/** `rentalId` from the body (writes), params (path-scoped reads), or query. */
export const rentalIdFromBodyParamsOrQuery: RentalIdResolver = async (req) =>
  firstString(req.body?.rentalId, req.params?.rentalId, req.query?.rentalId);

/**
 * `rentalId` from the PATH ONLY.
 *
 * Use this for any route whose path names the rental being acted on. The
 * body-then-params precedence above is convenient for writes whose body is the
 * payload, but it is unsafe when the handler reads `req.params.rentalId`: a
 * caller could send `{ rentalId: <a rental they own> }` on a path naming
 * someone else's rental, pass the access check against their own row (which
 * takes precedence), and then have the handler load the victim's row. Scoping
 * the check and the work to the same identifier is the whole point of the
 * middleware, so the two must never come from different places.
 */
export const rentalIdFromParams: RentalIdResolver = async (req) =>
  firstString(req.params?.rentalId);

/** `POST /screening-criteria/:id/activate` — the criteria row owns the rental. */
export const rentalIdFromScreeningCriteria: RentalIdResolver = async (req) => {
  const id = firstString(req.params?.id);
  if (!id) return undefined;
  const criteria = await prisma.screeningCriteria.findUnique({
    where: { id },
    select: { rentalId: true },
  });
  // The id was present but the criteria row no longer exists: 404, not 400.
  return criteria?.rentalId ?? null;
};

/** `POST /flags/:id/resolve` — the flag owns the rental. */
export const rentalIdFromFairHousingFlag: RentalIdResolver = async (req) => {
  const id = firstString(req.params?.id);
  if (!id) return undefined;
  const flag = await prisma.fairHousingFlag.findUnique({
    where: { id },
    select: { rentalId: true },
  });
  return flag?.rentalId ?? null;
};

/**
 * `POST /adverse-action/:id/(advance|rescind)` — notice.rentalId, falling back
 * to the linked application's rental when the notice was filed without one.
 */
export const rentalIdFromAdverseActionNotice: RentalIdResolver = async (req) => {
  const id = firstString(req.params?.id);
  if (!id) return undefined;
  const notice = await prisma.adverseActionNotice.findUnique({
    where: { id },
    select: {
      rentalId: true,
      Application: { select: { rentalId: true } },
    },
  });
  if (!notice) return null;
  return notice.rentalId ?? notice.Application?.rentalId ?? null;
};

/**
 * An Application id (path or body) -> the application's rental. Used by
 * `POST /adverse-action/pre-adverse` (body.applicationId) and by the
 * application-scoped fair-housing audit route.
 */
export const rentalIdFromApplication: RentalIdResolver = async (req) => {
  const id = firstString(
    req.params?.applicationId,
    req.body?.applicationId,
    req.query?.applicationId
  );
  if (!id) return undefined;
  const application = await prisma.application.findUnique({
    where: { id },
    select: { rentalId: true },
  });
  return application?.rentalId ?? null;
};

/**
 * A ScreeningReport id (body on create, path on read) -> application -> rental.
 * The report is the FCRA record; its application is the only trustworthy link
 * to the rental (never a client-supplied rentalId).
 */
export const rentalIdFromScreeningReport: RentalIdResolver = async (req) => {
  const id = firstString(
    req.params?.screeningReportId,
    req.body?.screeningReportId,
    req.query?.screeningReportId
  );
  if (!id) return undefined;
  const report = await prisma.screeningReport.findUnique({
    where: { id },
    select: { Application: { select: { rentalId: true } } },
  });
  return report?.Application?.rentalId ?? null;
};

// ---------------------------------------------------------------------------
// Applicant self-service notices.
// ---------------------------------------------------------------------------

/**
 * `GET /adverse-action/application/:applicationId`.
 *
 * The applicant is entitled to the notices filed against their own application
 * (FCRA disclosure), so they are allowed here — and ONLY here, read-only. The
 * operator side (ADMIN / manager / owner / creator) may read notices for any
 * application on their rental. A tenant looking at someone else's application
 * gets 403.
 */
export const requireNoticeAccess = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      res.status(401).json({ success: false, message: 'Not authorized' });
      return;
    }

    const applicationId = firstString(
      req.params?.applicationId,
      req.body?.applicationId,
      req.query?.applicationId
    );
    if (!applicationId) {
      res.status(400).json({ success: false, message: 'applicationId is required' });
      return;
    }

    const application = await prisma.application.findUnique({
      where: { id: applicationId },
      select: {
        applicantId: true,
        Rental: { select: { managerId: true, ownerId: true, createdById: true } },
      },
    });

    if (!application) {
      res.status(404).json({ success: false, message: 'Application not found' });
      return;
    }

    const isApplicant = application.applicantId === user.id;
    const isOperator = canAccessRental(user, application.Rental);

    if (!isApplicant && !isOperator) {
      res.status(403).json({ success: false, message: 'You do not have access to this application' });
      return;
    }

    next();
  } catch (error) {
    next(error);
  }
};
