/**
 * @deprecated This type definition has been removed. Use Rental interface instead.
 * All unit functionality is now handled through the unified Rental model.
 * 
 * Migration guide:
 * - Unit interface → Rental interface with unitNumber field
 * - CreateUnitRequest → CreateRentalDto with type: 'UNIT'
 * - UpdateUnitRequest → UpdateRentalDto
 *
 * The interfaces below describe the legacy "unit" shape that
 * `services/unitService.ts` still reads and writes while redirecting to the
 * unified Rental model. They are the only remaining consumers, so they model
 * that adapter's input/output (rather than the removed backend DTO) exactly.
 */

import { Rental } from './rental';

console.error('Unit types have been removed. Please use Rental interface instead.');

export interface Unit {
  /** @deprecated Use Rental interface directly */
  id: string;
  unitNumber: string;
  propertyId: string;
  floorNumber?: number | null;
  size?: number | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  rent: number;
  deposit?: number | null;
  isAvailable: boolean;
  dateAvailable?: Date;
  features?: string[] | Record<string, unknown> | null;
  description?: string;
  address: string;
  city: string;
  state: string;
  zipCode: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateUnitRequest {
  /** @deprecated Use CreateRentalDto instead */
  unitNumber: string;
  description?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  floorNumber?: number;
  size?: number;
  bedrooms?: number;
  bathrooms?: number;
  rent?: number;
  deposit?: number;
  isAvailable?: boolean;
  features?: string[] | Record<string, unknown> | null;
  managerId?: string;
  ownerId?: string;
  createdById?: string;
}

export interface UpdateUnitRequest {
  /** @deprecated Use UpdateRentalDto instead */
  unitNumber?: string;
  description?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  floorNumber?: number;
  size?: number;
  bedrooms?: number;
  bathrooms?: number;
  rent?: number;
  deposit?: number;
  isAvailable?: boolean;
  features?: string[] | Record<string, unknown> | null;
  managerId?: string;
  ownerId?: string;
  createdById?: string;
}

// Re-export for backward compatibility during transition
export type { Rental as UnitReplacement } from './rental';
