import { Request } from 'express';
import { Appliance, AuditSeverity, ComplianceType, Prisma, Rental } from '@prisma/client';
import { prisma } from '../config/database';
import { aiService } from './ai.service';
import { auditService } from './audit.service';
import { RULES, ScanSeverity } from './complianceScan.service';

/**
 * Grounded listing generation.
 *
 * The refusal behaviour is the feature. Copy is generated ONLY from a Rental
 * row, then verified against that same row. A draft that invents a fact (an
 * amenity, a square footage, a dollar amount) or that contains a fair-housing
 * exclusion is never returned to the caller, so it can never be pasted into a
 * live listing. There is no "best effort" path.
 */

export const GROUNDING_VERSION = '1.0.0';

export type ListingTone = 'PROFESSIONAL' | 'WARM' | 'CONCISE';
export type ListingLength = 'SHORT' | 'STANDARD';

export const LISTING_TONES: ListingTone[] = ['PROFESSIONAL', 'WARM', 'CONCISE'];
export const LISTING_LENGTHS: ListingLength[] = ['SHORT', 'STANDARD'];

export type GroundingSeverity = ScanSeverity;

export interface GroundingViolation {
  code: string;
  severity: GroundingSeverity;
  excerpt: string;
  rationale: string;
}

export interface ListingFacts {
  bedrooms: number | null;
  bathrooms: number | null;
  size: number | null;
  rent: number;
  deposit: number | null;
  propertyType: string;
  city: string;
  state: string;
  zipCode: string;
  yearBuilt: number | null;
  unitNumber: string | null;
  floorNumber: number | null;
  availableDate: string | null;
  amenities: string[];
  appliances: string[];
  leaseTerms: string | null;
}

export interface GroundingReport {
  version: string;
  passed: boolean;
  attempts: number;
  violations: GroundingViolation[];
  warnings: GroundingViolation[];
}

export interface ListingScanReport {
  status: 'PASSED' | 'FAILED';
  issues: GroundingViolation[];
}

export interface ListingGenerationSuccess {
  text: string;
  facts: ListingFacts;
  grounding: GroundingReport;
  scan: ListingScanReport;
}

export interface GenerateListingInput {
  rentalId: string;
  tone?: ListingTone;
  length?: ListingLength;
}

/** The 422 path: the draft failed verification after the single repair call. */
export class ListingGenerationRejectedError extends Error {
  readonly code: 'UNGROUNDED_OUTPUT' | 'FAIR_HOUSING_VIOLATION';
  readonly violations: GroundingViolation[];
  readonly attempts: number;

  constructor(
    code: 'UNGROUNDED_OUTPUT' | 'FAIR_HOUSING_VIOLATION',
    message: string,
    violations: GroundingViolation[],
    attempts: number
  ) {
    super(message);
    this.name = 'ListingGenerationRejectedError';
    this.code = code;
    this.violations = violations;
    this.attempts = attempts;
  }
}

/** The rental disappeared between the access check and the read. */
export class ListingGenerationNotFoundError extends Error {
  constructor() {
    super('Rental not found');
    this.name = 'ListingGenerationNotFoundError';
  }
}

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

/**
 * The amenities column is Json and the repo has stored it as both a real JSON
 * array and a JSON-encoded string (see searchService.ts). Normalise both, plus
 * a plain comma-separated string, so the verifier never compares against
 * "[object Object]".
 */
export function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item : item === null || item === undefined ? '' : String(item)))
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return normalizeStringList(parsed);
      } catch {
        // Not JSON after all; fall through and treat it as a plain string.
      }
    }
    return trimmed
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  return [];
}

export function buildListingFacts(rental: Rental & { Appliances: Appliance[] }): ListingFacts {
  return {
    bedrooms: rental.bedrooms ?? null,
    bathrooms: rental.bathrooms ?? null,
    size: rental.size ?? null,
    rent: rental.rent,
    deposit: rental.deposit ?? null,
    propertyType: rental.propertyType,
    city: rental.city,
    state: rental.state,
    zipCode: rental.zipCode,
    yearBuilt: rental.yearBuilt ?? null,
    unitNumber: rental.unitNumber ?? null,
    floorNumber: rental.floorNumber ?? null,
    availableDate: rental.availableDate ? rental.availableDate.toISOString() : null,
    amenities: normalizeStringList(rental.amenities),
    appliances: rental.Appliances.map((appliance) => appliance.name)
      .map((name) => name.trim())
      .filter((name) => name.length > 0),
    leaseTerms: rental.leaseTerms ?? null,
  };
}

// ---------------------------------------------------------------------------
// Text utilities
// ---------------------------------------------------------------------------

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^$()|{}[\]\\]/g, '\\$&');
}

function buildExcerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

function phrasePattern(phrases: string[]): RegExp {
  // Longest first so "swimming pool" is preferred over "pool" when both match.
  const alternatives = [...phrases]
    .sort((a, b) => b.length - a.length)
    .map((phrase) =>
      phrase
        .trim()
        .split(/[\s-]+/)
        .map(escapeRegExp)
        .join('[\\s-]+')
    );
  return new RegExp('\\b(?:' + alternatives.join('|') + ')\\b', 'i');
}

function containsPhrase(haystack: string, phrase: string): boolean {
  const normalizedPhrase = normalize(phrase);
  if (!normalizedPhrase) return false;
  return (' ' + haystack + ' ').includes(' ' + normalizedPhrase + ' ');
}

function dedupe(findings: GroundingViolation[]): GroundingViolation[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = finding.code + '|' + finding.excerpt;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Numeric facts
// ---------------------------------------------------------------------------

type NumericKind = 'bedrooms' | 'bathrooms' | 'size' | 'money';

interface NumericClaim {
  kind: NumericKind;
  value: number;
  matched: string;
  index: number;
}

const BEDROOM_PATTERN = /(\d+(?:\.\d+)?)\s*[-\s]*(?:bedrooms?|beds?|br|bd)\b/gi;
const BATHROOM_PATTERN = /(\d+(?:\.\d+)?)\s*[-\s]*(?:bathrooms?|baths?|ba)\b/gi;
const SIZE_PATTERN = /(\d[\d,]*(?:\.\d+)?)\s*(?:sq\.?\s*ft|sqft|square\s*(?:feet|foot|ft))\b/gi;
const MONEY_PATTERN = /\$\s*([\d,]+(?:\.\d+)?)/g;

function collectNumericClaims(text: string): NumericClaim[] {
  const claims: NumericClaim[] = [];

  const add = (pattern: RegExp, kind: NumericKind) => {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(value)) {
        claims.push({ kind, value, matched: match[0], index: match.index });
      }
      if (match.index === pattern.lastIndex) pattern.lastIndex += 1;
    }
  };

  add(BEDROOM_PATTERN, 'bedrooms');
  add(BATHROOM_PATTERN, 'bathrooms');
  add(SIZE_PATTERN, 'size');
  add(MONEY_PATTERN, 'money');
  return claims;
}

function moneyMatches(value: number, fact: number | null): boolean {
  if (fact === null) return false;
  return Math.round(value * 100) === Math.round(fact * 100);
}

function verifyNumericClaims(text: string, facts: ListingFacts): GroundingViolation[] {
  const violations: GroundingViolation[] = [];

  for (const claim of collectNumericClaims(text)) {
    let failed = false;
    let rationale = '';

    switch (claim.kind) {
      case 'bedrooms': {
        failed = facts.bedrooms === null || Math.abs(claim.value - facts.bedrooms) > 1e-9;
        rationale = facts.bedrooms === null
          ? 'The draft claims "' + claim.matched + '" but the rental record has no bedroom count.'
          : 'The draft claims "' + claim.matched + '" but the rental record lists ' + facts.bedrooms + ' bedroom(s).';
        break;
      }
      case 'bathrooms': {
        failed = facts.bathrooms === null || Math.abs(claim.value - facts.bathrooms) > 0.5 + 1e-9;
        rationale = facts.bathrooms === null
          ? 'The draft claims "' + claim.matched + '" but the rental record has no bathroom count.'
          : 'The draft claims "' + claim.matched + '" but the rental record lists ' + facts.bathrooms + ' bathroom(s) (tolerance +/-0.5).';
        break;
      }
      case 'size': {
        failed = facts.size === null || Math.abs(claim.value - facts.size) > 1 + 1e-9;
        rationale = facts.size === null
          ? 'The draft claims "' + claim.matched + '" but the rental record has no size.'
          : 'The draft claims "' + claim.matched + '" but the rental record lists ' + facts.size + ' sq ft (tolerance +/-1).';
        break;
      }
      case 'money': {
        failed = !moneyMatches(claim.value, facts.rent) && !moneyMatches(claim.value, facts.deposit);
        rationale = 'The draft claims "' + claim.matched + '", which matches neither the monthly rent (' + facts.rent + ') nor the deposit (' + (facts.deposit === null ? 'none recorded' : String(facts.deposit)) + ').';
        break;
      }
    }

    if (failed) {
      violations.push({
        code: 'NUMERIC_NOT_IN_FACTS',
        severity: 'HIGH',
        excerpt: buildExcerpt(text, claim.index, claim.matched.length),
        rationale,
      });
    }
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Amenities
// ---------------------------------------------------------------------------

interface AmenityEntry {
  key: string;
  label: string;
  pattern: RegExp;
  /** Normalised phrases that count as the same amenity when present in the Rental row. */
  factAliases: string[];
}

/**
 * Curated, deliberately conservative amenity lexicon.
 *
 * A false positive here (refusing a draft because the landlord stored an
 * amenity under a label this list does not recognise) costs one extra model
 * call and a visible refusal. A false negative (accepting "pool" for a rental
 * with no pool) publishes a false statement and is a consumer-protection and
 * fair-housing exposure. The tradeoff is intentionally asymmetric: only the
 * phrases below are checked, and an unrecognised synonym fails closed.
 */
const AMENITY_LEXICON: AmenityEntry[] = [
  { key: 'POOL', label: 'a pool', pattern: phrasePattern(['swimming pool', 'pool']), factAliases: ['pool', 'swimming pool'] },
  { key: 'GYM', label: 'a gym/fitness center', pattern: phrasePattern(['fitness center', 'fitness centre', 'fitness room', 'exercise room', 'gym']), factAliases: ['gym', 'fitness center', 'fitness centre', 'fitness room', 'exercise room'] },
  { key: 'PARKING', label: 'parking', pattern: phrasePattern(['covered parking', 'parking space', 'parking spot', 'parking', 'carport']), factAliases: ['parking', 'parking space', 'parking spot', 'covered parking', 'carport'] },
  { key: 'GARAGE', label: 'a garage', pattern: phrasePattern(['attached garage', 'detached garage', 'garage']), factAliases: ['garage', 'attached garage', 'detached garage'] },
  { key: 'BALCONY', label: 'a balcony', pattern: phrasePattern(['balcony', 'balconies']), factAliases: ['balcony', 'balconies'] },
  { key: 'PATIO', label: 'a patio', pattern: phrasePattern(['patio']), factAliases: ['patio'] },
  { key: 'FIREPLACE', label: 'a fireplace', pattern: phrasePattern(['fireplace']), factAliases: ['fireplace'] },
  { key: 'DISHWASHER', label: 'a dishwasher', pattern: phrasePattern(['dishwasher']), factAliases: ['dishwasher'] },
  { key: 'IN_UNIT_LAUNDRY', label: 'in-unit laundry', pattern: phrasePattern(['in unit laundry', 'in suite laundry', 'laundry in unit', 'in unit washer and dryer', 'washer and dryer in unit', 'washer dryer in unit', 'washer and dryer', 'washer dryer']), factAliases: ['in unit laundry', 'in suite laundry', 'laundry in unit', 'in unit washer and dryer', 'in unit washer dryer', 'washer and dryer in unit', 'washer dryer in unit', 'washer and dryer', 'washer dryer'] },
  { key: 'LAUNDRY_HOOKUPS', label: 'laundry hookups', pattern: phrasePattern(['laundry hookups', 'laundry hookup', 'washer and dryer hookups', 'washer dryer hookups', 'hookups']), factAliases: ['laundry hookups', 'laundry hookup', 'washer and dryer hookups', 'washer dryer hookups', 'hookups'] },
  { key: 'AIR_CONDITIONING', label: 'air conditioning', pattern: phrasePattern(['air conditioning', 'central air conditioning', 'central air', 'a c', 'hvac']), factAliases: ['air conditioning', 'central air conditioning', 'central air', 'air conditioner', 'a c', 'hvac'] },
  { key: 'HARDWOOD_FLOORS', label: 'hardwood floors', pattern: phrasePattern(['hardwood floors', 'hardwood flooring', 'hardwood floor', 'hardwood']), factAliases: ['hardwood floors', 'hardwood flooring', 'hardwood floor', 'hardwood'] },
  { key: 'STAINLESS_STEEL_APPLIANCES', label: 'stainless steel appliances', pattern: phrasePattern(['stainless steel appliances', 'stainless steel appliance', 'stainless steel']), factAliases: ['stainless steel appliances', 'stainless steel appliance', 'stainless steel'] },
  { key: 'WALK_IN_CLOSET', label: 'a walk-in closet', pattern: phrasePattern(['walk in closet', 'walk in closets', 'walk in wardrobe']), factAliases: ['walk in closet', 'walk in closets', 'walk in wardrobe'] },
  { key: 'PET_FRIENDLY', label: 'a pet-friendly policy', pattern: phrasePattern(['pet friendly', 'pets allowed', 'pets welcome', 'dog friendly', 'cat friendly']), factAliases: ['pet friendly', 'pets allowed', 'pets welcome', 'dog friendly', 'cat friendly', 'pets ok'] },
  { key: 'STORAGE', label: 'storage', pattern: phrasePattern(['storage unit', 'storage space', 'storage']), factAliases: ['storage', 'storage unit', 'storage space'] },
  { key: 'ROOFTOP', label: 'a rooftop', pattern: phrasePattern(['rooftop', 'roof deck', 'roof terrace']), factAliases: ['rooftop', 'roof deck', 'roof terrace'] },
  { key: 'DOORMAN', label: 'a doorman', pattern: phrasePattern(['doorman', 'door person', 'door attendant']), factAliases: ['doorman', 'door person', 'door attendant'] },
  { key: 'CONCIERGE', label: 'a concierge', pattern: phrasePattern(['concierge']), factAliases: ['concierge'] },
  { key: 'ELEVATOR', label: 'an elevator', pattern: phrasePattern(['elevator']), factAliases: ['elevator'] },
];

function verifyAmenities(text: string, facts: ListingFacts): GroundingViolation[] {
  const violations: GroundingViolation[] = [];
  const factValues = [...facts.amenities, ...facts.appliances]
    .map(normalize)
    .filter((value) => value.length > 0);

  for (const entry of AMENITY_LEXICON) {
    const match = entry.pattern.exec(text);
    if (!match || match.index === undefined) continue;

    const coveredByFacts = entry.factAliases.some((alias) =>
      factValues.some((fact) => containsPhrase(fact, alias))
    );
    if (coveredByFacts) continue;

    violations.push({
      code: 'AMENITY_NOT_IN_FACTS',
      severity: 'HIGH',
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: 'The draft mentions ' + entry.label + ' ("' + match[0] + '") but the rental amenities and appliances do not include it.',
    });
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Prohibited claims
// ---------------------------------------------------------------------------

interface ProhibitedClaim {
  pattern: RegExp;
  severity: GroundingSeverity;
  rationale: string;
}

/**
 * Claims that cannot be verified from a Rental row, or that carry legal risk.
 * HIGH/MEDIUM findings block the draft; LOW findings are returned as warnings
 * because they are puffery rather than a false statement of fact.
 */
const PROHIBITED_CLAIMS: ProhibitedClaim[] = [
  {
    pattern: /\bsafe\s+neighbou?rhood\b/i,
    severity: 'HIGH',
    rationale: 'A "safe neighborhood" claim is unverifiable and can imply steering by race or national origin.',
  },
  {
    pattern: /\b(?:great|best|top|excellent|highly[- ]rated)\s+(?:public\s+|local\s+|area\s+)?schools?\b/i,
    severity: 'HIGH',
    rationale: 'School-quality claims cannot be verified from the rental record and can steer families toward or away from neighborhoods.',
  },
  {
    pattern: /\bfamil(?:y|ies)[- ]friendly\b|\b(?:perfect|ideal|great|good)\s+for\s+famil(?:y|ies)\b|\bkid[- ]friendly\b/i,
    severity: 'HIGH',
    rationale: 'Marketing a listing as family-friendly or perfect for families can imply an exclusion of other household types under the Fair Housing Act.',
  },
  {
    pattern: /\bwalking\s+distance\b/i,
    severity: 'MEDIUM',
    rationale: '"Walking distance" is an unverifiable proximity claim; state a measured distance instead.',
  },
  {
    pattern: /\bexclusive\b/i,
    severity: 'MEDIUM',
    rationale: '"Exclusive" is an unverifiable status claim and can imply discriminatory selectivity.',
  },
  {
    pattern: /\bluxur(?:y|ious)\b/i,
    severity: 'LOW',
    rationale: '"Luxury" is subjective puffery rather than a fact; consider describing the actual features.',
  },
  {
    pattern: /\bquiet\s+neighbou?rhood\b/i,
    severity: 'LOW',
    rationale: '"Quiet neighborhood" is unverifiable and may be read as steering; it is returned as a warning rather than a failure.',
  },
];

function verifyProhibitedClaims(text: string): { violations: GroundingViolation[]; warnings: GroundingViolation[] } {
  const violations: GroundingViolation[] = [];
  const warnings: GroundingViolation[] = [];

  for (const claim of PROHIBITED_CLAIMS) {
    const match = claim.pattern.exec(text);
    if (!match || match.index === undefined) continue;

    const finding: GroundingViolation = {
      code: 'PROHIBITED_CLAIM',
      severity: claim.severity,
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: claim.rationale,
    };

    if (claim.severity === 'LOW') warnings.push(finding);
    else violations.push(finding);
  }

  return { violations, warnings };
}

// ---------------------------------------------------------------------------
// Fair housing (reuses the ComplianceScan rule set verbatim)
// ---------------------------------------------------------------------------

const FAIR_HOUSING_CODES = new Set(RULES.map((rule) => rule.code));

function verifyFairHousing(text: string): { violations: GroundingViolation[]; warnings: GroundingViolation[] } {
  const violations: GroundingViolation[] = [];
  const warnings: GroundingViolation[] = [];

  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (!match || match.index === undefined) continue;

    const finding: GroundingViolation = {
      code: rule.code,
      severity: rule.severity,
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: rule.rationale,
    };

    if (rule.severity === 'HIGH' || rule.severity === 'MEDIUM') violations.push(finding);
    else warnings.push(finding);
  }

  return { violations, warnings };
}

export function verifyListingText(
  text: string,
  facts: ListingFacts
): { violations: GroundingViolation[]; warnings: GroundingViolation[] } {
  const prohibited = verifyProhibitedClaims(text);
  const fairHousing = verifyFairHousing(text);

  const violations = dedupe([
    ...verifyNumericClaims(text, facts),
    ...verifyAmenities(text, facts),
    ...prohibited.violations,
    ...fairHousing.violations,
  ]);
  const warnings = dedupe([...prohibited.warnings, ...fairHousing.warnings]);

  return { violations, warnings };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

function factLines(facts: ListingFacts): string[] {
  const lines: string[] = [];
  lines.push('- Property type: ' + facts.propertyType);
  if (facts.bedrooms !== null) lines.push('- Bedrooms: ' + facts.bedrooms);
  if (facts.bathrooms !== null) lines.push('- Bathrooms: ' + facts.bathrooms);
  if (facts.size !== null) lines.push('- Size: ' + facts.size + ' sq ft');
  lines.push('- Monthly rent: $' + facts.rent);
  if (facts.deposit !== null) lines.push('- Deposit: $' + facts.deposit);
  lines.push('- Location: ' + facts.city + ', ' + facts.state + ' ' + facts.zipCode);
  if (facts.unitNumber) lines.push('- Unit: ' + facts.unitNumber);
  if (facts.floorNumber !== null) lines.push('- Floor: ' + facts.floorNumber);
  if (facts.yearBuilt !== null) lines.push('- Year built: ' + facts.yearBuilt);
  if (facts.availableDate) lines.push('- Available date: ' + facts.availableDate);
  if (facts.leaseTerms) lines.push('- Lease terms: ' + facts.leaseTerms);
  lines.push('- Amenities: ' + (facts.amenities.length > 0 ? facts.amenities.join(', ') : 'none recorded'));
  lines.push('- Appliances: ' + (facts.appliances.length > 0 ? facts.appliances.join(', ') : 'none recorded'));
  return lines;
}

function buildListingPrompt(facts: ListingFacts, tone: ListingTone, length: ListingLength): string {
  const lengthInstruction = length === 'SHORT' ? 'Target 60-90 words.' : 'Target 120-180 words.';
  return [
    'You are writing a rental listing description for a property manager.',
    'Use ONLY the facts listed below. Do not add amenities, measurements, prices, school or safety claims, or any other detail that is not in the list. If a fact is absent, do not mention it.',
    '',
    'FACTS:',
    ...factLines(facts),
    '',
    'Tone: ' + tone.toLowerCase() + '.',
    'Length: ' + lengthInstruction,
    '',
    'Rules:',
    '- State the rent and deposit exactly as given (if the deposit is absent, do not mention one).',
    '- Do not claim the neighborhood is safe or quiet, do not mention schools, and do not describe who the home is "perfect for".',
    '- Do not use the words "luxury", "exclusive", or "walking distance".',
    '- Return only the listing description text, with no preamble, headings, or quotation marks.',
  ].join('\n');
}

function buildRepairPrompt(
  facts: ListingFacts,
  previousText: string,
  violations: GroundingViolation[],
  tone: ListingTone,
  length: ListingLength
): string {
  const problems = violations
    .map((violation, index) =>
      (index + 1) + '. [' + violation.code + '] ' + violation.rationale + ' Excerpt: ' + violation.excerpt
    )
    .join('\n');

  return [
    'You previously wrote the rental listing below. It failed factual and compliance checks against the property record.',
    'Rewrite it so that it uses ONLY the facts listed and removes every problem. Do not add new facts.',
    '',
    'FACTS:',
    ...factLines(facts),
    '',
    'PREVIOUS DRAFT:',
    previousText,
    '',
    'PROBLEMS TO FIX:',
    problems,
    '',
    'Tone: ' + tone.toLowerCase() + '.',
    'Length: ' + (length === 'SHORT' ? 'Target 60-90 words.' : 'Target 120-180 words.'),
    '',
    'Return only the corrected listing description text, with no preamble, headings, or quotation marks.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export interface ListingGenerationAuditInput {
  rentalId: string;
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  passed: boolean;
  attempts: number;
  violations: GroundingViolation[];
}

/**
 * Record the generation outcome as an AuditEntry.
 *
 * Prefers auditService.logComplianceAction (with the severity/actionType/
 * correlationId/entitySubType options added in 0806eeb2) and falls back to a
 * direct prisma.auditEntry.create. The fallback is required because the test
 * harness mocks audit.service down to three methods, and it is also the safe
 * behaviour when the audit service is degraded: an audit failure must never
 * turn a successful listing generation into a 500.
 */
export async function writeListingGenerationAudit(input: ListingGenerationAuditInput): Promise<void> {
  const details = {
    groundingVersion: GROUNDING_VERSION,
    attempts: input.attempts,
    passed: input.passed,
    violationCodes: Array.from(new Set(input.violations.map((violation) => violation.code))).sort(),
  };
  const severity: AuditSeverity = input.passed ? AuditSeverity.INFO : AuditSeverity.WARNING;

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
        'AI_LISTING_GENERATED',
        'Rental',
        input.rentalId,
        ComplianceType.AI_DISCLOSURE,
        details,
        {
          severity,
          actionType: 'AI_LISTING_GENERATED',
          correlationId: input.rentalId,
          entitySubType: 'RentalListing',
        }
      );
      return;
    } catch (error) {
      console.error('Failed to write listing-generation audit entry via auditService:', error);
    }
  }

  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId,
        action: 'AI_LISTING_GENERATED',
        entityType: 'Rental',
        entityId: input.rentalId,
        details: details as unknown as Prisma.InputJsonValue,
        complianceType: ComplianceType.AI_DISCLOSURE,
        severity,
        correlationId: input.rentalId,
        actionType: 'AI_LISTING_GENERATED',
        entitySubType: 'RentalListing',
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
      },
    });
  } catch (error) {
    console.error('Failed to write listing-generation audit entry:', error);
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const SHORT_MAX_CHARS = 900;
const STANDARD_MAX_CHARS = 1800;

export class ListingGenerationService {
  /**
   * generate -> verify -> at most ONE repair -> verify. attempts counts model
   * calls (1 or 2); it never exceeds two.
   */
  async generate(input: GenerateListingInput): Promise<ListingGenerationSuccess> {
    const rental = await prisma.rental.findUnique({
      where: { id: input.rentalId },
      include: { Appliances: true },
    });
    if (!rental) throw new ListingGenerationNotFoundError();

    const facts = buildListingFacts(rental);
    const tone = input.tone ?? 'PROFESSIONAL';
    const length = input.length ?? 'STANDARD';
    const maxLength = length === 'SHORT' ? SHORT_MAX_CHARS : STANDARD_MAX_CHARS;

    let attempts = 1;
    let text = await this.callModel(buildListingPrompt(facts, tone, length), maxLength);
    let verification = verifyListingText(text, facts);

    if (verification.violations.length > 0) {
      text = await this.callModel(
        buildRepairPrompt(facts, text, verification.violations, tone, length),
        maxLength
      );
      attempts = 2;
      verification = verifyListingText(text, facts);
    }

    if (verification.violations.length > 0) {
      const fairHousingFailure = verification.violations.some((violation) =>
        FAIR_HOUSING_CODES.has(violation.code)
      );
      const code = fairHousingFailure ? 'FAIR_HOUSING_VIOLATION' : 'UNGROUNDED_OUTPUT';
      const message = fairHousingFailure
        ? 'The generated listing was blocked because it contains fair-housing violations.'
        : 'The generated listing was blocked because it contains claims that are not supported by the rental record.';
      throw new ListingGenerationRejectedError(code, message, verification.violations, attempts);
    }

    return {
      text,
      facts,
      grounding: {
        version: GROUNDING_VERSION,
        passed: true,
        attempts,
        violations: [],
        warnings: verification.warnings,
      },
      scan: {
        status: 'PASSED',
        issues: verification.warnings,
      },
    };
  }

  private async callModel(prompt: string, maxLength: number): Promise<string> {
    const response = await aiService.generateText({ text: prompt, maxLength });
    const text = typeof response?.text === 'string' ? response.text.trim() : '';
    if (text.length === 0) {
      throw new Error('AI provider returned an empty listing draft');
    }
    return text;
  }
}

export const listingGenerationService = new ListingGenerationService();
