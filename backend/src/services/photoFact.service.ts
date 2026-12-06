import { createHash } from 'crypto';
import {
  ComplianceType,
  PhotoFactStatus,
  PhotoListingAnalysis,
  PhotoRoomType,
  Prisma,
} from '@prisma/client';
import { prisma } from '../config/database';
import { RULES } from './complianceScan.service';
import {
  getPhotoFactProvider,
  PHOTO_FACT_PROMPT_VERSION,
  PhotoFactProviderError,
  PhotoFactProviderNotConfiguredError,
} from './photoFactProvider';

/**
 * Photo-to-listing fact extraction.
 *
 * THE PRODUCT CONTRACT
 * --------------------
 * A vision model reads ONE stored rental photo and proposes only amenities and
 * appliances that are visibly present. Every material fact (bedrooms,
 * bathrooms, size, rent, schools, safety, neighborhood, suitability for any
 * protected class) belongs to the Rental record and is never inferred from a
 * photograph. The model's output is a PROPOSAL; a human explicitly applies the
 * facts it accepts. PhotoListingAnalysis is the provenance row: a photo without
 * a COMPLETED analysis is not an accepted source of facts.
 */

// One source of truth: bumping the instruction text must change the hash that
// every provenance row records.
export const PHOTO_FACT_VERSION = PHOTO_FACT_PROMPT_VERSION;
export const MAX_OBSERVATIONS = 20;

export const PHOTO_CONDITIONS = ['EXCELLENT', 'GOOD', 'FAIR', 'POOR', 'UNKNOWN'] as const;
export const PHOTO_LIGHTING = ['BRIGHT', 'NATURAL', 'ARTIFICIAL', 'DIM', 'UNKNOWN'] as const;
export const PHOTO_ROOM_TYPES: PhotoRoomType[] = [
  PhotoRoomType.LIVING_ROOM,
  PhotoRoomType.BEDROOM,
  PhotoRoomType.KITCHEN,
  PhotoRoomType.DINING_ROOM,
  PhotoRoomType.BATHROOM,
  PhotoRoomType.HOME_OFFICE,
  PhotoRoomType.OUTDOOR,
  PhotoRoomType.OTHER,
];

/**
 * Canonical proposal vocabulary. Only these strings may ever be written to a
 * Rental. The provider returns free-text observation labels; the service maps
 * them onto this fixed lexicon by case-insensitive substring matching, so a
 * model cannot smuggle an arbitrary amenity name into the listing.
 */
export const PHOTO_AMENITY_LABELS: string[] = [
  'Hardwood floors',
  'Tile floors',
  'Carpet',
  'Fireplace',
  'Balcony',
  'Patio',
  'Deck',
  'Pool',
  'Gym',
  'Parking',
  'Garage',
  'Dishwasher',
  'Washer/dryer',
  'Air conditioning',
  'Natural light',
  'Walk-in closet',
  'Updated kitchen',
  'Stainless steel appliances',
  'Granite countertops',
];

export const PHOTO_APPLIANCE_LABELS: string[] = [
  'Refrigerator',
  'Stove/oven',
  'Dishwasher',
  'Microwave',
  'Washer',
  'Dryer',
  'Air conditioner',
];

/**
 * Aliases exist because a vision model writes "wood flooring", not our display
 * string "Hardwood floors". The canonical label itself is always included.
 */
const AMENITY_KEYWORDS: Record<string, string[]> = {
  'Hardwood floors': ['hardwood', 'wood floor', 'wood flooring', 'oak floor'],
  'Tile floors': ['tile floor', 'tiled floor', 'ceramic tile', 'porcelain tile'],
  Carpet: ['carpet', 'carpeting'],
  Fireplace: ['fireplace'],
  Balcony: ['balcony', 'balconies'],
  Patio: ['patio'],
  Deck: ['deck'],
  Pool: ['swimming pool', 'pool'],
  Gym: ['gym', 'fitness center', 'fitness room'],
  Parking: ['parking', 'parking space', 'parking spot', 'carport'],
  Garage: ['garage'],
  Dishwasher: ['dishwasher'],
  'Washer/dryer': ['washer', 'dryer', 'laundry hookup', 'laundry room'],
  'Air conditioning': ['air conditioning', 'air conditioner', 'central air', 'hvac', 'a/c'],
  'Natural light': ['natural light', 'sunlight', 'sunny', 'large windows', 'floor-to-ceiling windows'],
  'Walk-in closet': ['walk-in closet', 'walk in closet', 'walk-in wardrobe'],
  'Updated kitchen': ['updated kitchen', 'renovated kitchen', 'remodeled kitchen', 'modern kitchen'],
  'Stainless steel appliances': ['stainless steel', 'stainless-steel'],
  'Granite countertops': ['granite', 'quartz countertop', 'stone countertop'],
};

const APPLIANCE_KEYWORDS: Record<string, string[]> = {
  Refrigerator: ['refrigerator', 'fridge'],
  'Stove/oven': ['stove', 'oven', 'cooktop'],
  Dishwasher: ['dishwasher'],
  Microwave: ['microwave'],
  Washer: ['washer', 'washing machine'],
  Dryer: ['dryer', 'clothes dryer'],
  'Air conditioner': ['air conditioner', 'air conditioning', 'central air', 'hvac', 'ac unit'],
};

const VALID_CATEGORIES = ['FEATURE', 'APPLIANCE', 'CONDITION', 'LIGHTING', 'ROOM'];

export interface PhotoFactObservation {
  label: string;
  category: string;
  confidence: number;
}

export interface PhotoFactWarning {
  code: 'UNSUPPORTED_FACT';
  excerpt: string;
  message: string;
}

export interface PhotoFactViolation {
  ruleId: string;
  severity: string;
  excerpt: string;
}

export class PhotoFactError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly violations?: PhotoFactViolation[];

  constructor(
    statusCode: number,
    code: string,
    message: string,
    violations?: PhotoFactViolation[]
  ) {
    super(message);
    this.name = 'PhotoFactError';
    this.statusCode = statusCode;
    this.code = code;
    this.violations = violations;
  }
}

/**
 * Stable prompt hash. The image id is included so two analyses of the same
 * photo are distinguishable in an audit, while the prompt version lets a later
 * reviewer reconstruct the exact instruction that produced a row.
 */
export function hashPhotoFactPrompt(imageId: number | string): string {
  return createHash('sha256')
    .update(PHOTO_FACT_VERSION + String(imageId), 'utf8')
    .digest('hex');
}

function freshPattern(pattern: RegExp): RegExp {
  // Shared rule objects may carry /g in the future; a sticky lastIndex would
  // make scans depend on call order.
  return new RegExp(pattern.source, pattern.flags.replace('g', ''));
}

function buildExcerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

/**
 * Material-fact claims that a photograph cannot establish. Even when the model
 * puts a number in an observation label, the label is dropped: bedrooms,
 * bathrooms, size and price come from the Rental record, not a picture.
 */
const UNSUPPORTED_FACT_PATTERNS: RegExp[] = [
  /\b\d+(?:\.\d+)?\s*(?:bed(?:room)?s?|bdrms?|br|bath(?:room)?s?|ba)\b/i,
  /\b\d[\d,.]*\s*(?:sq\.?\s*ft|sqft|sq\.?\s*feet|square\s+f(?:ee|oo)t|square\s+met(?:er|re)s?|sq\.?\s*m)\b/i,
  /\$\s?\d[\d,.]*/,
  /\b\d[\d,.]*\s*(?:dollars?|usd|per\s+month|\/\s*mo(?:nth)?)\b/i,
  /\b(?:rent|deposit|price|cost)\b[^\d]{0,15}\d/i,
];

function findUnsupportedFact(label: string): RegExpExecArray | null {
  for (const pattern of UNSUPPORTED_FACT_PATTERNS) {
    const match = freshPattern(pattern).exec(label);
    if (match) return match;
  }
  return null;
}

export function scanFairHousingObservations(
  observations: PhotoFactObservation[]
): PhotoFactViolation[] {
  const violations: PhotoFactViolation[] = [];
  for (const observation of observations) {
    for (const rule of RULES) {
      const match = freshPattern(rule.pattern).exec(observation.label);
      if (!match || match.index === undefined) continue;
      violations.push({
        ruleId: rule.code,
        severity: rule.severity,
        excerpt: buildExcerpt(observation.label, match.index, match[0].length),
      });
    }
  }
  return violations;
}

/**
 * Map free-text observation labels onto the canonical proposal lexicons. The
 * provider has no amenity/appliance array to trust; everything below is derived
 * from what the model said it could SEE.
 */
function deriveProposals(
  observations: PhotoFactObservation[],
  labels: string[],
  keywords: Record<string, string[]>
): string[] {
  const proposed: string[] = [];
  for (const observation of observations) {
    const haystack = observation.label.toLowerCase();
    for (const label of labels) {
      if (proposed.includes(label)) continue;
      const needles = [label.toLowerCase(), ...(keywords[label] ?? [])];
      if (needles.some((needle) => needle !== '' && haystack.includes(needle))) {
        proposed.push(label);
      }
    }
  }
  return proposed;
}

interface NormalisedExtraction {
  roomType: PhotoRoomType;
  condition: string;
  lighting: string;
  observations: PhotoFactObservation[];
  warnings: PhotoFactWarning[];
}

function normaliseExtraction(extraction: {
  roomType: string;
  condition: string;
  lighting: string;
  observations: Array<{ label: string; category: string; confidence: number }>;
}): NormalisedExtraction {
  const roomType = PHOTO_ROOM_TYPES.includes(extraction.roomType as PhotoRoomType)
    ? (extraction.roomType as PhotoRoomType)
    : PhotoRoomType.OTHER;

  const conditionRaw = String(extraction.condition ?? '').toUpperCase();
  const condition = (PHOTO_CONDITIONS as readonly string[]).includes(conditionRaw)
    ? conditionRaw
    : 'UNKNOWN';

  const lightingRaw = String(extraction.lighting ?? '').toUpperCase();
  const lighting = (PHOTO_LIGHTING as readonly string[]).includes(lightingRaw)
    ? lightingRaw
    : 'UNKNOWN';

  const observations: PhotoFactObservation[] = [];
  const warnings: PhotoFactWarning[] = [];
  const seen = new Set<string>();

  for (const raw of extraction.observations ?? []) {
    if (!raw || typeof raw.label !== 'string') continue;
    const label = raw.label.trim();
    if (label.length < 2 || label.length > 80) continue;

    const category = String(raw.category ?? '').toUpperCase();
    if (!VALID_CATEGORIES.includes(category)) continue;

    const unsupported = findUnsupportedFact(label);
    if (unsupported) {
      warnings.push({
        code: 'UNSUPPORTED_FACT',
        excerpt: unsupported[0].trim(),
        message:
          'Bedroom, bathroom, size and price facts come from the rental record, not a photo.',
      });
      continue;
    }

    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const confidence =
      typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
        ? Math.min(1, Math.max(0, raw.confidence))
        : 0.5;

    observations.push({ label, category, confidence });
  }

  return {
    roomType,
    condition,
    lighting,
    observations: observations.slice(0, MAX_OBSERVATIONS),
    warnings,
  };
}

export interface SerializedPhotoAnalysis {
  id: string;
  rentalId: string;
  imageId: number;
  imageUrl: string;
  provider: string;
  model: string;
  status: PhotoFactStatus;
  roomType: PhotoRoomType | null;
  condition: string | null;
  lighting: string | null;
  observations: Prisma.JsonValue;
  proposedAmenities: string[];
  proposedAppliances: string[];
  warnings: Prisma.JsonValue;
  disclosureLabel: string;
  disclosureRequired: boolean;
  createdAt: Date;
  completedAt: Date | null;
  appliedAt: Date | null;
  appliedAmenities: string[];
  appliedAppliances: string[];
}

/**
 * Public row projection. promptHash, errorMessage, requestedById, blockReason
 * and the internal violation payload stay server-side.
 */
export function serializeAnalysis(row: PhotoListingAnalysis): SerializedPhotoAnalysis {
  return {
    id: row.id,
    rentalId: row.rentalId,
    imageId: row.imageId,
    imageUrl: row.imageUrl,
    provider: row.provider,
    model: row.model,
    status: row.status,
    roomType: row.roomType,
    condition: row.condition,
    lighting: row.lighting,
    observations: row.observations,
    proposedAmenities: row.proposedAmenities,
    proposedAppliances: row.proposedAppliances,
    warnings: row.warnings,
    disclosureLabel: row.disclosureLabel,
    disclosureRequired: row.disclosureRequired,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    appliedAt: row.appliedAt,
    appliedAmenities: row.appliedAmenities,
    appliedAppliances: row.appliedAppliances,
  };
}

interface PhotoFactAuditInput {
  action: 'PHOTO_FACTS_EXTRACTED' | 'PHOTO_FACTS_APPLIED';
  entityType: 'RentalImage' | 'Rental';
  entityId: string;
  rentalId: string;
  userId: string;
  details: Record<string, unknown>;
}

/**
 * Direct write on purpose. The Jest setup mocks audit.service down to three
 * methods, so routing compliance evidence through it would silently drop every
 * photo-analysis audit row in tests and in any deployment with a partial mock.
 * A failed audit write is logged and swallowed; it must not turn a completed
 * extraction into a 500.
 */
async function writePhotoFactAudit(input: PhotoFactAuditInput): Promise<void> {
  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        complianceType: ComplianceType.FAIR_HOUSING,
        severity: 'INFO',
        correlationId: input.rentalId,
        actionType: 'AI_PHOTO_ANALYSIS',
        entitySubType: 'PhotoListingAnalysis',
        details: input.details as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    console.error('Failed to persist photo-fact audit entry:', error);
  }
}

function readStringArray(value: Prisma.JsonValue | null | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      return [];
    }
  }
  return [];
}

function canonicalise(value: string, allowed: string[]): string | null {
  const key = value.trim().toLowerCase();
  return allowed.find((candidate) => candidate.toLowerCase() === key) ?? null;
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const key = value.trim().toLowerCase();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    output.push(value.trim());
  }
  return output;
}

function readFactSelection(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new PhotoFactError(400, 'INVALID_FACTS', field + ' must be an array of strings.');
  }
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new PhotoFactError(400, 'INVALID_FACTS', field + ' must be an array of strings.');
    }
  }
  return value as string[];
}

export interface AnalyzePhotoInput {
  rentalId: string;
  imageId: number;
  actorId: string;
}

export interface ApplyFactsInput {
  rentalId: string;
  analysisId: string;
  actorId: string;
  amenities?: unknown;
  appliances?: unknown;
}

export interface RentalFacts {
  amenities: string[];
  appliances: string[];
}

export class PhotoFactService {
  async analyzePhoto(input: AnalyzePhotoInput): Promise<{
    analysis: SerializedPhotoAnalysis;
    image: { id: number; url: string };
  }> {
    const { rentalId, imageId, actorId } = input;

    const image = await prisma.rentalImage.findFirst({ where: { id: imageId, rentalId } });
    if (!image) {
      throw new PhotoFactError(404, 'IMAGE_NOT_FOUND', 'Photo not found for this rental.');
    }

    const provider = getPhotoFactProvider();

    // The row exists BEFORE the provider call on purpose: a deployment that is
    // unconfigured, or a provider that hangs, must leave an auditable attempt
    // instead of a silent 5xx with no provenance.
    const pending = await prisma.photoListingAnalysis.create({
      data: {
        rentalId,
        imageId,
        imageUrl: image.url,
        provider: provider.name,
        model: provider.model,
        status: PhotoFactStatus.PENDING,
        promptHash: hashPhotoFactPrompt(imageId),
        requestedById: actorId,
      },
    });

    let extraction;
    try {
      extraction = await provider.extract({ imageUrl: image.url, mimeType: image.mimetype });
    } catch (error) {
      if (error instanceof PhotoFactProviderNotConfiguredError) {
        await prisma.photoListingAnalysis.update({
          where: { id: pending.id },
          data: {
            status: PhotoFactStatus.BLOCKED,
            blockReason: 'PROVIDER_NOT_CONFIGURED',
            errorMessage: 'PROVIDER_NOT_CONFIGURED',
          },
        });
        throw new PhotoFactError(
          503,
          'PHOTO_ANALYSIS_NOT_CONFIGURED',
          'Photo fact extraction is not configured for this deployment.'
        );
      }

      if (error instanceof PhotoFactProviderError) {
        console.error('Photo fact provider failed:', error.message);
      } else {
        console.error('Photo fact provider failed unexpectedly:', error);
      }
      await prisma.photoListingAnalysis.update({
        where: { id: pending.id },
        data: {
          status: PhotoFactStatus.FAILED,
          errorMessage: 'PROVIDER_ERROR',
        },
      });
      throw new PhotoFactError(
        502,
        'PHOTO_ANALYSIS_FAILED',
        'Photo fact extraction is unavailable right now.'
      );
    }

    const normalised = normaliseExtraction(extraction);

    const violations = scanFairHousingObservations(normalised.observations);
    if (violations.length > 0) {
      // A blocked row must carry no observations: the rejected text is evidence
      // of the violation, not a fact anybody may later apply.
      await prisma.photoListingAnalysis.update({
        where: { id: pending.id },
        data: {
          status: PhotoFactStatus.BLOCKED,
          blockReason: 'FAIR_HOUSING_VIOLATION',
          violations: violations as unknown as Prisma.InputJsonValue,
          observations: Prisma.DbNull,
        },
      });
      throw new PhotoFactError(
        422,
        'FAIR_HOUSING_VIOLATION',
        'The photo description contains a fair-housing violation.',
        violations
      );
    }

    const proposedAmenities = deriveProposals(
      normalised.observations,
      PHOTO_AMENITY_LABELS,
      AMENITY_KEYWORDS
    );
    const proposedAppliances = deriveProposals(
      normalised.observations,
      PHOTO_APPLIANCE_LABELS,
      APPLIANCE_KEYWORDS
    );

    const completedAt = new Date();
    const completed = await prisma.photoListingAnalysis.update({
      where: { id: pending.id },
      data: {
        status: PhotoFactStatus.COMPLETED,
        roomType: normalised.roomType,
        condition: normalised.condition,
        lighting: normalised.lighting,
        observations: normalised.observations as unknown as Prisma.InputJsonValue,
        proposedAmenities,
        proposedAppliances,
        warnings: normalised.warnings as unknown as Prisma.InputJsonValue,
        completedAt,
      },
    });

    await writePhotoFactAudit({
      action: 'PHOTO_FACTS_EXTRACTED',
      entityType: 'RentalImage',
      entityId: String(imageId),
      rentalId,
      userId: actorId,
      details: {
        analysisId: pending.id,
        roomType: normalised.roomType,
        observationCount: normalised.observations.length,
        proposedAmenities,
        proposedAppliances,
      },
    });

    return {
      analysis: serializeAnalysis(completed),
      image: { id: image.id, url: image.url },
    };
  }

  async listAnalyses(rentalId: string, limit = 20): Promise<SerializedPhotoAnalysis[]> {
    const requested = Number.isFinite(limit) ? Math.trunc(limit) : 20;
    const take = Math.min(Math.max(requested, 1), 50);
    const rows = await prisma.photoListingAnalysis.findMany({
      where: { rentalId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
    return rows.map(serializeAnalysis);
  }

  async applyFacts(input: ApplyFactsInput): Promise<{
    analysis: SerializedPhotoAnalysis;
    rentalFacts: RentalFacts;
  }> {
    const { rentalId, analysisId, actorId } = input;

    const analysis = await prisma.photoListingAnalysis.findFirst({
      where: { id: analysisId, rentalId },
    });
    if (!analysis) {
      throw new PhotoFactError(
        404,
        'ANALYSIS_NOT_FOUND',
        'Photo analysis not found for this rental.'
      );
    }

    if (analysis.status !== PhotoFactStatus.COMPLETED) {
      throw new PhotoFactError(
        409,
        'ANALYSIS_NOT_COMPLETED',
        'Only a completed photo analysis can be applied.'
      );
    }

    if (analysis.appliedAt) {
      throw new PhotoFactError(
        409,
        'ALREADY_APPLIED',
        'These photo facts have already been applied.'
      );
    }

    const amenityInput = readFactSelection(input.amenities, 'amenities');
    const applianceInput = readFactSelection(input.appliances, 'appliances');

    const proposedAmenities = analysis.proposedAmenities ?? [];
    const proposedAppliances = analysis.proposedAppliances ?? [];

    const selectedAmenities: string[] = [];
    for (const value of dedupeStrings(amenityInput)) {
      const canonical = canonicalise(value, proposedAmenities);
      if (!canonical) {
        throw new PhotoFactError(
          400,
          'INVALID_FACTS',
          'Unknown amenity "' +
            value +
            '". Allowed amenities: ' +
            (proposedAmenities.length > 0 ? proposedAmenities.join(', ') : 'none') +
            '.'
        );
      }
      selectedAmenities.push(canonical);
    }

    const selectedAppliances: string[] = [];
    for (const value of dedupeStrings(applianceInput)) {
      const canonical = canonicalise(value, proposedAppliances);
      if (!canonical) {
        throw new PhotoFactError(
          400,
          'INVALID_FACTS',
          'Unknown appliance "' +
            value +
            '". Allowed appliances: ' +
            (proposedAppliances.length > 0 ? proposedAppliances.join(', ') : 'none') +
            '.'
        );
      }
      selectedAppliances.push(canonical);
    }

    if (selectedAmenities.length === 0 && selectedAppliances.length === 0) {
      throw new PhotoFactError(
        400,
        'INVALID_FACTS',
        'Select at least one proposed amenity or appliance to apply.'
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // Claim the analysis atomically. Two operators applying the same row at
      // once must not both report success (and both write appliances): the
      // second update sees appliedAt already set and loses the race.
      const claim = await tx.photoListingAnalysis.updateMany({
        where: {
          id: analysis.id,
          rentalId,
          status: PhotoFactStatus.COMPLETED,
          appliedAt: null,
        },
        data: {
          appliedAt: new Date(),
          appliedById: actorId,
          appliedAmenities: selectedAmenities,
          appliedAppliances: selectedAppliances,
        },
      });
      if (claim.count === 0) {
        throw new PhotoFactError(
          409,
          'ALREADY_APPLIED',
          'These photo facts have already been applied.'
        );
      }

      const rental = await tx.rental.findUnique({ where: { id: rentalId } });
      if (!rental) {
        throw new PhotoFactError(404, 'RENTAL_NOT_FOUND', 'Rental not found.');
      }

      const existingAmenities = readStringArray(rental.amenities);
      const mergedAmenities = [...existingAmenities];
      const amenitySeen = new Set(existingAmenities.map((name) => name.trim().toLowerCase()));
      for (const amenity of selectedAmenities) {
        const key = amenity.trim().toLowerCase();
        if (amenitySeen.has(key)) continue;
        amenitySeen.add(key);
        mergedAmenities.push(amenity);
      }
      // Keep existing order and append new facts. Refuse rather than silently
      // dropping a fact the operator explicitly selected at the cap.
      if (mergedAmenities.length > 50) {
        throw new PhotoFactError(
          409,
          'AMENITY_LIMIT_REACHED',
          'This rental already has 50 amenities. Remove one before applying another.'
        );
      }
      const cappedAmenities = mergedAmenities;

      await tx.rental.update({
        where: { id: rentalId },
        data: { amenities: cappedAmenities as unknown as Prisma.InputJsonValue },
      });

      const existingAppliances = await tx.appliance.findMany({
        where: { rentalId },
        select: { name: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const applianceSeen = new Set(
        existingAppliances.map((appliance) => appliance.name.trim().toLowerCase())
      );
      const createdNames: string[] = [];
      for (const appliance of selectedAppliances) {
        const key = appliance.trim().toLowerCase();
        if (applianceSeen.has(key)) continue;
        applianceSeen.add(key);
        createdNames.push(appliance);
      }
      if (createdNames.length > 0) {
        await tx.appliance.createMany({
          data: createdNames.map((name) => ({
            rentalId,
            name,
            type: 'PHOTO_EXTRACTED',
          })),
        });
      }

      const updated = await tx.photoListingAnalysis.findUniqueOrThrow({
        where: { id: analysis.id },
      });

      const rentalFacts: RentalFacts = {
        amenities: cappedAmenities,
        appliances: [
          ...existingAppliances.map((appliance) => appliance.name),
          ...createdNames,
        ],
      };

      return { updated, rentalFacts };
    });

    await writePhotoFactAudit({
      action: 'PHOTO_FACTS_APPLIED',
      entityType: 'Rental',
      entityId: rentalId,
      rentalId,
      userId: actorId,
      details: {
        analysisId: analysis.id,
        imageId: analysis.imageId,
        appliedAmenities: selectedAmenities,
        appliedAppliances: selectedAppliances,
      },
    });

    return {
      analysis: serializeAnalysis(result.updated),
      rentalFacts: result.rentalFacts,
    };
  }
}

export const photoFactService = new PhotoFactService();
