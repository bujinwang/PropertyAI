/**
 * @deprecated This type definition has been removed. Use Rental interface instead.
 * All property functionality is now handled through the unified Rental model.
 * 
 * Migration guide:
 * - Property interface → Rental interface with type: 'PROPERTY'
 * - CreatePropertyRequest → CreateRentalDto with type: 'PROPERTY'
 * - UpdatePropertyRequest → UpdateRentalDto
 */

import { Rental } from './rental';

console.error('Property types have been removed. Please use Rental interface instead.');

export type Property = Rental;

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- deprecated shim kept for downstream compatibility
export interface CreatePropertyRequest {
  /** @deprecated Use CreateRentalDto instead */
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- deprecated shim kept for downstream compatibility
export interface UpdatePropertyRequest {
  /** @deprecated Use UpdateRentalDto instead */
}

// Re-export for backward compatibility during transition
// `PropertyType` is an enum (a value), so it must stay a value re-export;
// `PropertyReplacement` is a type and needs `export type` under isolatedModules.
export { PropertyType } from './rental';
export type { Rental as PropertyReplacement } from './rental';
