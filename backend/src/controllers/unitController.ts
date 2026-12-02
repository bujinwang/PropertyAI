/**
 * Unit controller — restored as a compatibility view over `Rental`.
 *
 * The schema has no `Unit` model: units are `Rental` rows carrying a
 * `unitNumber`. This controller used to alias all 13 handlers to a 410
 * `deprecatedResponse`. CRUD has been restored by delegating to the shared
 * adapter in `legacyRentalCrud.ts`.
 *
 * Export NAMES are intentionally unchanged because `routes/unitRoutes.ts`
 * references them through the default object. The relationship helpers are
 * deliberately NOT aliased to the destructive handlers: before this restore,
 * `DELETE /api/units/:id/tenant` pointed at `deleteUnit`, which would have
 * deleted the entire Rental row once the endpoint became live again.
 */
import { Request, Response } from 'express';
import { prisma } from '../config/database';
import { clampInt } from '../utils/listQuery';
import {
  listRentals,
  createRentalFromLegacy,
  getRentalByIdLegacy,
  updateRentalFromLegacy,
  deleteRentalByIdLegacy,
  setAvailabilityFromLegacy,
  listByPropertyLegacy,
  occupancyNotSupported,
  tenantAssignmentNotSupported,
} from './legacyRentalCrud';

export const getAllUnits = listRentals;
export const getUnits = listRentals;
export const getPublicUnits = listRentals;
export const createUnit = createRentalFromLegacy;
export const getUnitById = getRentalByIdLegacy;
export const updateUnit = updateRentalFromLegacy;
export const deleteUnit = deleteRentalByIdLegacy;

/**
 * GET /api/units/vacant — flat array of currently vacant rentals.
 *
 * The dashboard (`dashboard/src/services/dashboardService.ts`) consumes this as
 * a bare JSON array; do NOT wrap it in the legacy `{ status, data }` envelope.
 *
 * The Rental model has no parent Property relation, so `propertyId` and `id`
 * are the same value: the rental IS the unit on this legacy surface.
 * `availableDate` falls back to `createdAt` because the column is nullable and
 * the dashboard renders a date unconditionally.
 *
 * Route ordering matters: this handler is registered BEFORE `GET /:id` in
 * unitRoutes.ts, otherwise Express binds "vacant" as an id and 404s.
 */
export async function getVacantUnits(req: Request, res: Response): Promise<Response> {
  try {
    const limit = clampInt(req.query.limit, 5, 1, 50);

    const rentals = await prisma.rental.findMany({
      where: { isAvailable: true, status: 'ACTIVE' },
      orderBy: { availableDate: 'asc' },
      take: limit,
    });

    return res.status(200).json(
      rentals.map((rental) => ({
        id: rental.id,
        propertyId: rental.id,
        unitNumber: rental.unitNumber ?? rental.title,
        address: rental.address,
        city: rental.city,
        state: rental.state,
        size: rental.size,
        bedrooms: rental.bedrooms,
        bathrooms: rental.bathrooms,
        rent: rental.rent,
        availableDate: (rental.availableDate ?? rental.createdAt).toISOString(),
        description: rental.description ?? null,
      }))
    );
  } catch (error) {
    console.error('Failed to list vacant units', error);
    return res.status(500).json({ status: 'error', message: 'Failed to list vacant units' });
  }
}

export const getUnitsByProperty = listByPropertyLegacy;
export const getPropertyOccupancy = occupancyNotSupported;
export const setUnitAvailability = setAvailabilityFromLegacy;
export const assignTenant = tenantAssignmentNotSupported;
export const removeTenant = tenantAssignmentNotSupported;

export default {
  getAllUnits,
  getVacantUnits,
  getUnits,
  createUnit,
  getUnitById,
  updateUnit,
  deleteUnit,
  getPublicUnits,
  getUnitsByProperty,
  getPropertyOccupancy,
  setUnitAvailability,
  assignTenant,
  removeTenant,
};
