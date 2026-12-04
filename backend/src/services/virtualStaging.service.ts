import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { Request } from 'express';
import {
  AuditSeverity,
  ComplianceType,
  Prisma,
  RentalImage,
  VirtualStagedImage,
  VirtualStagingRoom,
  VirtualStagingStatus,
  VirtualStagingStyle,
} from '@prisma/client';
import { prisma } from '../config/database';
import { auditService } from './audit.service';
import { RULES } from './complianceScan.service';
import type { ScanRule } from './complianceScan.service';
import {
  getStagingProvider,
  outputImageFormat,
  StagingProviderNotConfiguredError,
  STAGING_OUTPUT_DIR,
} from './stagingProvider';

export const MAX_STAGING_NOTES_LENGTH = 400;

/**
 * Fixed instruction block. Virtual staging is a disclosure-heavy operation:
 * the model is allowed to dress the room, never to alter the unit's material
 * facts. Keeping this text constant (and hashing it into promptHash) makes a
 * later "what did we actually ask for?" audit answerable.
 */
const STAGING_INSTRUCTIONS =
  "Add furniture, rugs, art and decor only. Do not change walls, windows, doors, flooring, ceilings, fixtures, appliances or the view. Preserve the room's original dimensions, camera angle and lighting. Photorealistic interior photograph.";

const ROOM_LABELS: Record<VirtualStagingRoom, string> = {
  LIVING_ROOM: 'living room',
  BEDROOM: 'bedroom',
  KITCHEN: 'kitchen',
  DINING_ROOM: 'dining room',
  BATHROOM: 'bathroom',
  HOME_OFFICE: 'home office',
  OUTDOOR: 'outdoor space',
};

const STYLE_LABELS: Record<VirtualStagingStyle, string> = {
  MODERN: 'modern',
  SCANDINAVIAN: 'Scandinavian',
  TRADITIONAL: 'traditional',
  INDUSTRIAL: 'industrial',
  MINIMAL: 'minimalist',
};

export type StagingViolation = {
  ruleId: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  excerpt: string;
};

export interface StagingStructuralRule {
  id: string;
  label: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  pattern: RegExp;
  rationale: string;
}

/**
 * Structural / feature claims that staging must never invent.
 *
 * Virtual staging may add furniture and decor only; inventing fixtures or
 * amenities is a misrepresentation of the unit and an MLS/fair-housing
 * problem. These rules are deliberately independent of the fair-housing
 * RULES: a note can be perfectly non-discriminatory and still claim a
 * fireplace the unit does not have.
 */
export const STAGING_STRUCTURAL_RULES: StagingStructuralRule[] = [
  {
    id: 'FIREPLACE',
    label: 'fireplace',
    severity: 'HIGH',
    pattern: /\bfire\s?places?\b/i,
    rationale: 'A fireplace is a built-in fixture; staging may not add one.',
  },
  {
    id: 'BALCONY_PATIO_DECK',
    label: 'balcony, patio or deck',
    severity: 'HIGH',
    pattern: /\b(?:balcon(?:y|ies)|patios?|decks?)\b/i,
    rationale: 'Outdoor structures are part of the unit and cannot be staged in.',
  },
  {
    id: 'VIEW',
    label: 'a water, mountain, city or skyline view',
    severity: 'HIGH',
    pattern:
      /\b(?:water|ocean|lake|mountain|city|skyline)\s+views?\b|\bviews?\s+of\s+(?:the\s+)?(?:water|ocean|lake|mountains?|city|skyline)\b/i,
    rationale: 'A view is a material fact about the unit; staging must not manufacture one.',
  },
  {
    id: 'VAULTED_CEILING',
    label: 'vaulted ceiling',
    severity: 'HIGH',
    pattern: /\bvaulted\s+ceilings?\b/i,
    rationale: 'Ceiling height and shape are structural and must be preserved.',
  },
  {
    id: 'SKYLIGHT',
    label: 'skylight',
    severity: 'HIGH',
    pattern: /\bskylights?\b/i,
    rationale: 'A skylight is a roof/ceiling fixture, not decor.',
  },
  {
    id: 'HARDWOOD_FLOORS',
    label: 'hardwood floors',
    severity: 'HIGH',
    pattern: /\bhardwood\b/i,
    rationale: 'Flooring is explicitly preserved by the staging prompt.',
  },
  {
    id: 'STONE_COUNTERTOPS',
    label: 'granite, quartz or marble countertops',
    severity: 'HIGH',
    pattern: /\b(?:granite|quartz|marble)\b/i,
    rationale: 'Countertop material is a finish the apartment either has or does not have.',
  },
  {
    id: 'STAINLESS_STEEL_APPLIANCES',
    label: 'stainless steel appliances',
    severity: 'HIGH',
    pattern: /\bstainless(?:\s+steel)?\b/i,
    rationale: 'Appliances and their finish are fixtures and must not be changed.',
  },
  {
    id: 'RENOVATED',
    label: 'recently renovated or remodeled',
    severity: 'HIGH',
    pattern: /\b(?:renovated|remodeled|remodelled|refurbished)\b/i,
    rationale: 'Renovation status is a material fact that staging cannot assert.',
  },
  {
    id: 'NEW_FLOORS_KITCHEN_BATH',
    label: 'new floors, kitchen or bathroom',
    severity: 'HIGH',
    pattern: /\bnew(?:ly)?\s+(?:floors?|kitchen|bath(?:room)?s?)\b/i,
    rationale: 'New finishes or rooms are material claims, not decor.',
  },
  {
    id: 'SQUARE_FOOTAGE',
    label: 'square footage',
    severity: 'HIGH',
    pattern: /\b(?:sq\.?\s*ft\.?|square\s+f(?:ee|oo)t)\b/i,
    rationale: 'Dimensions are data, not styling; the prompt preserves them exactly.',
  },
  {
    id: 'POOL',
    label: 'pool',
    severity: 'HIGH',
    pattern: /\b(?:swimming\s+)?pool\b(?!\s+table)/i,
    rationale: 'A pool is an amenity of the property, not furniture.',
  },
  {
    id: 'GYM',
    label: 'gym',
    severity: 'HIGH',
    pattern: /\b(?:home\s+)?gym(?:nasium)?\b/i,
    rationale: 'A gym is a building amenity; a staged room is not a gym.',
  },
  {
    id: 'GARAGE',
    label: 'garage',
    severity: 'HIGH',
    pattern: /\bgarage\b/i,
    rationale: 'Parking is a material lease term and cannot be staged in.',
  },
];

/**
 * The shared fair-housing RULES target exclusionary phrasing ("no children"),
 * not positive steering ("perfect for young families"). Steering is still a
 * familial-status violation, so staging adds this one narrow rule on top of
 * the shared set. Kept here (not in complianceScan) because it is specific to
 * staging notes and because the shared rule set is owned by another layer.
 */
export const STAGING_SUPPLEMENTAL_FAIR_HOUSING_RULES: ScanRule[] = [
  {
    code: 'FAMILIAL_STATUS_STEERING',
    severity: 'HIGH',
    pattern:
      /\b(?:(?:perfect|great|ideal|suitable|designed)\s+for\s+(?:young\s+)?(?:families|kids|children)|(?:families|kids|children)\s+welcome|family[-\s]friendly|kid[-\s]friendly)\b/i,
    rationale:
      'Advertising a preference for families with children is familial-status steering under the Fair Housing Act.',
  },
];

/**
 * One error type for every declarative staging failure, so the controller can
 * map status/code/message (and optional violations) without a switch on
 * strings. Provider exceptions deliberately never travel through this class.
 */
export class VirtualStagingError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly violations?: StagingViolation[];

  constructor(statusCode: number, code: string, message: string, violations?: StagingViolation[]) {
    super(message);
    this.name = 'VirtualStagingError';
    this.statusCode = statusCode;
    this.code = code;
    this.violations = violations;
  }
}

function buildExcerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

function freshPattern(pattern: RegExp): RegExp {
  // Shared rule objects may carry /g in the future; a sticky lastIndex would
  // make scans depend on call order.
  return new RegExp(pattern.source, pattern.flags.replace('g', ''));
}

export function scanFairHousing(notes: string): StagingViolation[] {
  const violations: StagingViolation[] = [];
  for (const rule of [...RULES, ...STAGING_SUPPLEMENTAL_FAIR_HOUSING_RULES]) {
    if (rule.severity !== 'HIGH' && rule.severity !== 'MEDIUM') continue;
    const match = freshPattern(rule.pattern).exec(notes);
    if (!match || match.index === undefined) continue;
    violations.push({
      ruleId: rule.code,
      severity: rule.severity,
      excerpt: buildExcerpt(notes, match.index, match[0].length),
    });
  }
  return violations;
}

export function scanStructuralClaims(notes: string): StagingViolation[] {
  const violations: StagingViolation[] = [];
  for (const rule of STAGING_STRUCTURAL_RULES) {
    const match = freshPattern(rule.pattern).exec(notes);
    if (!match || match.index === undefined) continue;
    violations.push({
      ruleId: rule.id,
      severity: rule.severity,
      excerpt: buildExcerpt(notes, match.index, match[0].length),
    });
  }
  return violations;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export interface BuildStagingPromptInput {
  roomType: VirtualStagingRoom;
  style: VirtualStagingStyle;
  notes?: string | null;
}

/**
 * Fixed-vocabulary prompt. Notes are appended ONLY after both note scans have
 * passed, so a blocked attempt's persisted promptText never contains the
 * rejected text.
 */
export function buildStagingPrompt(input: BuildStagingPromptInput): string {
  const base = capitalize(ROOM_LABELS[input.roomType]) + ' staged in a ' + STYLE_LABELS[input.style] + ' style. ' + STAGING_INSTRUCTIONS;
  return input.notes ? base + '\n\nDesigner notes: ' + input.notes : base;
}

export function hashStagingPrompt(prompt: string): string {
  return createHash('sha256').update(prompt, 'utf8').digest('hex');
}

function isValidRoom(value: unknown): value is VirtualStagingRoom {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ROOM_LABELS, value);
}

function isValidStyle(value: unknown): value is VirtualStagingStyle {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STYLE_LABELS, value);
}

export interface CreateVirtualStagingInput {
  rentalId: string;
  requestedById?: string;
  sourceImageId?: number | string | null;
  roomType?: unknown;
  style?: unknown;
  notes?: unknown;
  ipAddress?: string;
  userAgent?: string;
}

export interface VirtualStagingResult {
  id: string;
  status: VirtualStagingStatus;
  roomType: VirtualStagingRoom;
  style: VirtualStagingStyle;
  disclosureLabel: string;
  disclosureRequired: boolean;
  outputUrl: string | null;
  outputMimeType: string | null;
  provider: string;
  model: string;
  createdAt: Date;
  completedAt: Date | null;
}

type StagingAuditAction =
  | 'VIRTUAL_STAGING_COMPLETED'
  | 'VIRTUAL_STAGING_BLOCKED'
  | 'VIRTUAL_STAGING_FAILED';

interface StagingAuditInput {
  action: StagingAuditAction;
  rowId: string;
  rentalId: string;
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  severity: AuditSeverity;
  details: Record<string, unknown>;
}

/**
 * Compliance evidence must never be silently dropped: prefer the real audit
 * service, fall back to the same row shape when it is unavailable (the Jest
 * setup mocks audit.service down to three methods). Audit failure is logged
 * and swallowed - it must not turn a staged image into a 500.
 */
async function writeStagingAudit(input: StagingAuditInput): Promise<void> {
  const writer = (auditService as unknown as {
    logComplianceAction?: (
      req: Request,
      action: string,
      entityType: string,
      entityId: string,
      complianceType: ComplianceType,
      details?: unknown,
      options?: {
        severity?: AuditSeverity;
        actionType?: string;
        correlationId?: string;
        entitySubType?: string;
      }
    ) => Promise<unknown>;
  }).logComplianceAction;

  if (typeof writer === 'function') {
    try {
      const requestLike = {
        user: input.userId ? { id: input.userId } : undefined,
        ip: input.ipAddress,
        socket: { remoteAddress: input.ipAddress },
        headers: input.userAgent ? { 'user-agent': input.userAgent } : {},
      } as unknown as Request;

      await writer.call(
        auditService,
        requestLike,
        input.action,
        'VirtualStagedImage',
        input.rowId,
        ComplianceType.FAIR_HOUSING,
        input.details,
        {
          severity: input.severity,
          actionType: input.action,
          correlationId: input.rentalId,
          entitySubType: 'VirtualStaging',
        }
      );
      return;
    } catch (error) {
      console.error('Failed to write virtual-staging audit entry via auditService:', error);
    }
  }

  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId,
        action: input.action,
        entityType: 'VirtualStagedImage',
        entityId: input.rowId,
        complianceType: ComplianceType.FAIR_HOUSING,
        severity: input.severity,
        correlationId: input.rentalId,
        actionType: input.action,
        entitySubType: 'VirtualStaging',
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        details: input.details as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (error) {
    console.error('Failed to persist virtual-staging audit entry:', error);
  }
}

function toStagingResult(row: VirtualStagedImage): VirtualStagingResult {
  return {
    id: row.id,
    status: row.status,
    roomType: row.roomType,
    style: row.style,
    disclosureLabel: row.disclosureLabel,
    disclosureRequired: row.disclosureRequired,
    outputUrl: row.outputUrl,
    outputMimeType: row.outputMimeType,
    provider: row.provider,
    model: row.model,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

function normaliseNotes(notes: unknown): string | null {
  if (notes === undefined || notes === null) return null;
  if (typeof notes !== 'string') {
    throw new VirtualStagingError(400, 'INVALID_NOTES', 'notes must be a string.');
  }
  const trimmed = notes.trim();
  if (trimmed.length > MAX_STAGING_NOTES_LENGTH) {
    throw new VirtualStagingError(
      400,
      'NOTES_TOO_LONG',
      'notes must be ' + MAX_STAGING_NOTES_LENGTH + ' characters or fewer.'
    );
  }
  return trimmed === '' ? null : trimmed;
}

export class VirtualStagingService {
  /**
   * Source-photo picker. Ordering is featured-first then oldest so the
   * dashboard's default choice matches the marketing photo when one exists.
   */
  async listSources(rentalId: string): Promise<
    Array<{ id: number; url: string; isFeatured: boolean; createdAt: Date }>
  > {
    return prisma.rentalImage.findMany({
      where: { rentalId },
      select: { id: true, url: true, isFeatured: true, createdAt: true },
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
    });
  }

  private async resolveSourceImage(
    rentalId: string,
    sourceImageId: number | string | null | undefined
  ): Promise<RentalImage> {
    const supplied =
      sourceImageId !== undefined &&
      sourceImageId !== null &&
      String(sourceImageId).trim() !== '';

    if (supplied) {
      const parsed = Number(sourceImageId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new VirtualStagingError(
          404,
          'SOURCE_IMAGE_NOT_FOUND',
          'The selected source image does not belong to this rental.'
        );
      }
      const image = await prisma.rentalImage.findFirst({ where: { id: parsed, rentalId } });
      if (!image) {
        throw new VirtualStagingError(
          404,
          'SOURCE_IMAGE_NOT_FOUND',
          'The selected source image does not belong to this rental.'
        );
      }
      return image;
    }

    const fallback = await prisma.rentalImage.findFirst({
      where: { rentalId },
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!fallback) {
      throw new VirtualStagingError(
        409,
        'NO_SOURCE_IMAGE',
        'This rental has no photos available for virtual staging.'
      );
    }
    return fallback;
  }

  /**
   * create -> scan -> PENDING row -> provider -> COMPLETED/BLOCKED/FAILED.
   *
   * The row is written BEFORE the provider call on purpose: a deployment that
   * is misconfigured, or a provider that hangs, must still leave an auditable
   * attempt instead of a silent 5xx.
   */
  /**
   * Recent renders for one rental, newest first. The dashboard needs this to show
   * that a prior attempt was blocked or failed, and an operator needs it to know
   * which images in the wild carry a staging disclosure.
   */
  async list(rentalId: string, limit = 50): Promise<VirtualStagingResult[]> {
    const rows = await prisma.virtualStagedImage.findMany({
      where: { rentalId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return rows.map(toStagingResult);
  }

  async create(input: CreateVirtualStagingInput): Promise<VirtualStagingResult> {
    if (!input.requestedById) {
      throw new VirtualStagingError(401, 'UNAUTHORIZED', 'Not authorized.');
    }

    if (!isValidRoom(input.roomType)) {
      throw new VirtualStagingError(
        400,
        'INVALID_ROOM',
        'roomType must be one of: ' + Object.keys(ROOM_LABELS).join(', ') + '.'
      );
    }
    if (!isValidStyle(input.style)) {
      throw new VirtualStagingError(
        400,
        'INVALID_STYLE',
        'style must be one of: ' + Object.keys(STYLE_LABELS).join(', ') + '.'
      );
    }

    const roomType = input.roomType;
    const style = input.style;
    const notes = normaliseNotes(input.notes);
    const source = await this.resolveSourceImage(input.rentalId, input.sourceImageId);
    const provider = getStagingProvider();

    const basePrompt = buildStagingPrompt({ roomType, style });
    const fairHousingViolations = notes ? scanFairHousing(notes) : [];
    const structuralViolations = notes ? scanStructuralClaims(notes) : [];

    const block = fairHousingViolations.length
      ? {
          code: 'FAIR_HOUSING_VIOLATION',
          message: 'The staging notes contain language that violates fair-housing rules.',
          violations: fairHousingViolations,
        }
      : structuralViolations.length
        ? {
            code: 'STRUCTURAL_CLAIM',
            message: 'The staging notes describe features that virtual staging must not add.',
            violations: structuralViolations,
          }
        : null;

    if (block) {
      const blocked = await prisma.virtualStagedImage.create({
        data: {
          rentalId: input.rentalId,
          sourceImageId: source.id,
          sourceImageUrl: source.url,
          roomType,
          style,
          requestNotes: notes,
          promptText: basePrompt,
          promptHash: hashStagingPrompt(basePrompt),
          provider: provider.name,
          model: provider.model,
          status: VirtualStagingStatus.BLOCKED,
          blockReason: block.code,
          violations: block.violations as unknown as Prisma.InputJsonValue,
          requestedById: input.requestedById,
        },
      });

      await writeStagingAudit({
        action: 'VIRTUAL_STAGING_BLOCKED',
        rowId: blocked.id,
        rentalId: input.rentalId,
        userId: input.requestedById,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        severity: AuditSeverity.WARNING,
        details: {
          sourceImageId: source.id,
          roomType,
          style,
          blockReason: block.code,
          ruleIds: block.violations.map((violation) => violation.ruleId),
        },
      });

      throw new VirtualStagingError(422, block.code, block.message, block.violations);
    }

    const prompt = notes ? buildStagingPrompt({ roomType, style, notes }) : basePrompt;

    const row = await prisma.virtualStagedImage.create({
      data: {
        rentalId: input.rentalId,
        sourceImageId: source.id,
        sourceImageUrl: source.url,
        roomType,
        style,
        requestNotes: notes,
        promptText: prompt,
        promptHash: hashStagingPrompt(prompt),
        provider: provider.name,
        model: provider.model,
        status: VirtualStagingStatus.PENDING,
        requestedById: input.requestedById,
      },
    });

    let generated;
    try {
      generated = await provider.generate({
        prompt,
        sourceImageUrl: source.url,
        mimeType: source.mimetype || 'image/jpeg',
      });
    } catch (error) {
      if (error instanceof StagingProviderNotConfiguredError) {
        await prisma.virtualStagedImage.update({
          where: { id: row.id },
          data: {
            status: VirtualStagingStatus.BLOCKED,
            blockReason: 'PROVIDER_NOT_CONFIGURED',
          },
        });

        await writeStagingAudit({
          action: 'VIRTUAL_STAGING_BLOCKED',
          rowId: row.id,
          rentalId: input.rentalId,
          userId: input.requestedById,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          severity: AuditSeverity.WARNING,
          details: {
            sourceImageId: source.id,
            roomType,
            style,
            blockReason: 'PROVIDER_NOT_CONFIGURED',
          },
        });

        throw new VirtualStagingError(
          503,
          'STAGING_PROVIDER_NOT_CONFIGURED',
          'Virtual staging is not configured for this deployment.'
        );
      }

      // Never persist, return OR log the provider's exception text: some
      // upstream auth errors echo the API key. Log only the error class name.
      console.error(
        'Virtual staging provider failed:',
        error instanceof Error ? error.name : 'UnknownError'
      );
      await prisma.virtualStagedImage.update({
        where: { id: row.id },
        data: {
          status: VirtualStagingStatus.FAILED,
          errorMessage: 'The staging provider did not return an image.',
        },
      });

      await writeStagingAudit({
        action: 'VIRTUAL_STAGING_FAILED',
        rowId: row.id,
        rentalId: input.rentalId,
        userId: input.requestedById,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        severity: AuditSeverity.WARNING,
        details: {
          sourceImageId: source.id,
          roomType,
          style,
          provider: provider.name,
          model: provider.model,
        },
      });

      throw new VirtualStagingError(
        502,
        'STAGING_PROVIDER_FAILED',
        'Virtual staging is unavailable right now.'
      );
    }

    // A provider can answer 200 with an image type we cannot serve. That is a
    // provider failure from the caller's point of view, not an internal bug, so
    // it takes the 502 path and leaves a FAILED row instead of a PENDING one.
    let format: ReturnType<typeof outputImageFormat>;
    try {
      format = outputImageFormat(generated.buffer, generated.mimeType);
    } catch (error) {
      console.error('Virtual staging provider returned an unsupported image format:', error instanceof Error ? error.name : 'UnknownError');
      await prisma.virtualStagedImage.update({
        where: { id: row.id },
        data: {
          status: VirtualStagingStatus.FAILED,
          errorMessage: 'The staging provider returned an unsupported image format.',
        },
      });
      await writeStagingAudit({
        action: 'VIRTUAL_STAGING_FAILED',
        rowId: row.id,
        rentalId: input.rentalId,
        userId: input.requestedById,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        severity: AuditSeverity.WARNING,
        details: { sourceImageId: source.id, roomType, style, unsupportedFormat: true },
      });
      throw new VirtualStagingError(
        502,
        'STAGING_PROVIDER_FAILED',
        'Virtual staging is unavailable right now.'
      );
    }
    const filename = row.id + '.' + format.extension;
    const outputUrl = '/uploads/staging/' + filename;

    try {
      await fs.mkdir(STAGING_OUTPUT_DIR, { recursive: true });
      await fs.writeFile(path.join(STAGING_OUTPUT_DIR, filename), generated.buffer);
    } catch (error) {
      console.error('Failed to store staged image:', error);
      await prisma.virtualStagedImage.update({
        where: { id: row.id },
        data: {
          status: VirtualStagingStatus.FAILED,
          errorMessage: 'The staged image could not be stored.',
        },
      });

      await writeStagingAudit({
        action: 'VIRTUAL_STAGING_FAILED',
        rowId: row.id,
        rentalId: input.rentalId,
        userId: input.requestedById,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        severity: AuditSeverity.WARNING,
        details: { sourceImageId: source.id, roomType, style, storageFailure: true },
      });

      throw new VirtualStagingError(
        500,
        'STAGING_STORAGE_FAILED',
        'The staged image could not be saved.'
      );
    }

    const completed = await prisma.virtualStagedImage.update({
      where: { id: row.id },
      data: {
        status: VirtualStagingStatus.COMPLETED,
        outputUrl,
        outputMimeType: format.mimeType,
        outputWidth: generated.width ?? null,
        outputHeight: generated.height ?? null,
        completedAt: new Date(),
      },
    });

    await writeStagingAudit({
      action: 'VIRTUAL_STAGING_COMPLETED',
      rowId: completed.id,
      rentalId: input.rentalId,
      userId: input.requestedById,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      severity: AuditSeverity.INFO,
      details: {
        sourceImageId: source.id,
        roomType,
        style,
        provider: provider.name,
        model: provider.model,
        outputMimeType: format.mimeType,
        outputWidth: generated.width ?? null,
        outputHeight: generated.height ?? null,
      },
    });

    return toStagingResult(completed);
  }
}

export const virtualStagingService = new VirtualStagingService();
