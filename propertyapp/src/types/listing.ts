/**
 * @deprecated This type definition has been removed. Use Rental interface instead.
 * All listing functionality is now handled through the unified Rental model.
 * 
 * Migration guide:
 * - Listing interface → Rental interface with isActive: true
 * - CreateListingRequest → CreateRentalDto
 * - UpdateListingRequest → UpdateRentalDto
 */

import type { Rental } from './rental';

console.error('Listing types have been removed. Please use Rental interface instead.');

export type Listing = Rental;

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- deprecated shim kept for downstream compatibility
export interface CreateListingRequest {
  /** @deprecated Use CreateRentalDto instead */
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- deprecated shim kept for downstream compatibility
export interface UpdateListingRequest {
  /** @deprecated Use UpdateRentalDto instead */
}

// Re-export for backward compatibility during transition
export type { Rental as ListingReplacement } from './rental';