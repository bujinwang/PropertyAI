import { Request } from 'express';
import { AuditSeverity, ComplianceType, Prisma, PropertyType, Rental } from '@prisma/client';
import { prisma } from '../config/database';
import { aiService } from './ai.service';
import { auditService } from './audit.service';
import { RULES, ScanSeverity } from './complianceScan.service';

/**
 * Comparable Market Analysis (Phase 1, T1.4).
 *
 * WHAT THIS IS
 * ------------
 * A CMA that answers "what should this unit rent for?" using ONLY rows this
 * platform has observed: the operator's own active listings (asking rents) and
 * the leases that were actually signed through the platform (achieved rents).
 * It makes no external call. It is not a Zestimate. The previous
 * /api/market-intelligence surface returned a literal 2450 for every caller;
 * that is worse than no answer, because a landlord cannot tell an observation
 * from a placeholder. This module refuses to price a unit from a sample it
 * cannot stand behind.
 *
 * The deliberate difference from the grounded listing endpoint
 * (listingGeneration.service.ts): a listing draft that fails verification is
 * discarded and the request 422s, because publishing invented copy is the
 * harm. Here the computed table IS the product; the prose is decoration. If
 * the model invents a number or makes a compliance claim, the numbers are
 * still true and useful, so the request returns 200 with a deterministic
 * summary built from the statistics. Never 422, never withhold the table.
 *
 * PERCENTILE METHOD
 * -----------------
 * Nearest-rank, NO interpolation. For percentile p, rank = ceil(p/100 * n),
 * then value = sorted[rank - 1] (clamped to [1, n]). median = p50.
 * At n=4, p50 is the 2nd smallest observed value; linear interpolation would
 * report the midpoint of the 2nd and 3rd values, which is a rent the platform
 * never observed. Every figure returned here is a real observed figure (or, for
 * rentPerSqft, the exact quotient of one observed rent and one observed size).
 *
 * COMPS UNIVERSE
 * --------------
 * OPERATOR SCOPE: both series are restricted to rows the caller operates —
 * managerId, ownerId or createdById equals the caller (the same three-way rule
 * requireRentalAccess applies). This is not an optimization: aggregate rents
 * derived from other operators' books are their data, and a manager must not be
 * able to infer a competitor's portfolio from this endpoint.
 *
 * Asking: Rental rows matching the subject's city (case-insensitive), state
 * (case-insensitive), propertyType, isActive === true, id !== subject.id and
 * rent > 0. When the subject has a bedroom count, comps must be within +/-1
 * bedroom; null-bedroom comps are excluded in that case.
 * Achieved: Lease rows whose Rental matches the same city/state/propertyType/
 * bedroom filters (subject excluded), rentAmount > 0, startDate within the
 * last 24 months.
 *
 * City/state equality is pushed into SQL (mode: 'insensitive') so the query
 * never loads the platform's whole Rental/Lease tables to filter in memory. The
 * subject's own values are trimmed first; a stored comp value with surrounding
 * whitespace does not match (there is no trim() in Prisma's filter API).
 *
 * isActive is intentionally NOT applied to the achieved series. A signed lease
 * is historical evidence: the unit may have been taken off the market after
 * signing, and requiring isActive === true would make the series structurally
 * empty (a rental that satisfies the achieved filter would always also be an
 * asking comp, so "achieved-only" evidence could never exist).
 *
 * The two series are never mixed: asking is the headline, achieved is separate
 * evidence of what was actually signed.
 */

export const MARKET_ANALYSIS_VERSION = '1.0.0';
export const MINIMUM_COMPARABLES = 3;
export const ACHIEVED_WINDOW_MONTHS = 24;

export interface MarketSeriesStats {
  sampleSize: number;
  median: number;
  p25: number;
  p75: number;
  min: number;
  max: number;
}

export interface RentPerSqftStats {
  sampleSize: number;
  median: number;
}

export interface MarketAnalysisFilters {
  city: string;
  state: string;
  propertyType: PropertyType;
  bedroomsMin: number | null;
  bedroomsMax: number | null;
  askingWindow: 'current listings';
  achievedWindowMonths: 24;
}

export interface MarketAnalysisSubject {
  rentalId: string;
  city: string;
  state: string;
  propertyType: PropertyType;
  bedrooms: number | null;
  bathrooms: number | null;
  size: number | null;
  rent: number;
  deposit: number | null;
}

export type MarketGroundingSeverity = ScanSeverity;

export interface MarketGroundingViolation {
  code: string;
  severity: MarketGroundingSeverity;
  excerpt: string;
  rationale: string;
}

export interface MarketGroundingReport {
  version: string;
  passed: boolean;
  attempts: number;
  violations: MarketGroundingViolation[];
}

export interface MarketAnalysisSummary {
  text: string;
  source: 'MODEL' | 'DETERMINISTIC';
  grounding: MarketGroundingReport;
}

export interface MarketAnalysisResult {
  subject: MarketAnalysisSubject;
  filters: MarketAnalysisFilters;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
  summary: MarketAnalysisSummary;
  notes: string[];
}

/**
 * modelCalled is transport metadata, not part of the 200 body: the route uses
 * it to decide whether an AIUsageLog row (and an AI disclosure) is honest. It is
 * true iff aiService.generateText was actually invoked, even if it later threw.
 */
export interface MarketAnalysisOutcome {
  analysis: MarketAnalysisResult;
  modelCalled: boolean;
}

/** The 409 path. Never constructed unless BOTH series are below the minimum. */
export class InsufficientComparablesError extends Error {
  readonly code = 'INSUFFICIENT_COMPARABLES';
  readonly minimum = MINIMUM_COMPARABLES;
  readonly sampleSize: number;
  readonly filters: MarketAnalysisFilters;
  readonly askingSampleSize: number;
  readonly achievedSampleSize: number;

  constructor(
    sampleSize: number,
    filters: MarketAnalysisFilters,
    askingSampleSize: number,
    achievedSampleSize: number
  ) {
    super(
      'Not enough comparable rentals to price this unit. ' +
        sampleSize +
        ' found; ' +
        MINIMUM_COMPARABLES +
        ' required.'
    );
    this.name = 'InsufficientComparablesError';
    this.sampleSize = sampleSize;
    this.filters = filters;
    this.askingSampleSize = askingSampleSize;
    this.achievedSampleSize = achievedSampleSize;
  }
}

/** The rental disappeared between the access check and the read. */
export class MarketAnalysisNotFoundError extends Error {
  constructor() {
    super('Rental not found');
    this.name = 'MarketAnalysisNotFoundError';
  }
}

// ---------------------------------------------------------------------------
// Percentiles and series statistics
// ---------------------------------------------------------------------------

/**
 * Nearest-rank percentile over an ASCENDING-sorted array. No interpolation.
 * p is 0 < p <= 100. Exported so the method is testable in isolation.
 */
export function nearestRank(sortedAscending: number[], percentile: number): number {
  if (sortedAscending.length === 0) {
    throw new Error('nearestRank requires at least one observation');
  }
  const rank = Math.ceil((percentile / 100) * sortedAscending.length);
  const index = Math.min(sortedAscending.length, Math.max(1, rank)) - 1;
  return sortedAscending[index];
}

export function computeSeries(values: number[]): MarketSeriesStats | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    sampleSize: sorted.length,
    median: nearestRank(sorted, 50),
    p25: nearestRank(sorted, 25),
    p75: nearestRank(sorted, 75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Formats 1850 as $1,850, or 2.055 as $2.06 when the value carries cents. */
export function formatMoney(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const fractional = Math.abs(rounded - Math.round(rounded)) > 1e-9;
  return (
    '$' +
    rounded.toLocaleString('en-US', {
      minimumFractionDigits: fractional ? 2 : 0,
      maximumFractionDigits: fractional ? 2 : 0,
    })
  );
}

function bedroomLabel(bedrooms: number | null): string {
  return bedrooms === null ? 'rental' : bedrooms + '-bedroom';
}

// ---------------------------------------------------------------------------
// Comps universe (platform-observed rows only)
// ---------------------------------------------------------------------------

interface AskingComp {
  city: string;
  state: string;
  rent: number;
  size: number | null;
}

interface AchievedComp {
  city: string;
  state: string;
  rentAmount: number;
}

function normalizeLocationPart(value: string): string {
  return value.trim().toLowerCase();
}

function locationMatches(
  candidate: { city: string; state: string },
  subject: Rental
): boolean {
  return (
    normalizeLocationPart(candidate.city) === normalizeLocationPart(subject.city) &&
    normalizeLocationPart(candidate.state) === normalizeLocationPart(subject.state)
  );
}

/**
 * A null-bedroom subject accepts comps of any bedroom count. That is what the
 * contract asks for (the +/-1 filter only applies when the subject has a
 * count), but it widens the sample, so the filter echo in the response makes it
 * visible.
 */
function bedroomRange(subject: Rental): { gte: number; lte: number } | null {
  if (subject.bedrooms === null) return null;
  return { gte: subject.bedrooms - 1, lte: subject.bedrooms + 1 };
}

/**
 * Active listings the CALLER operates in the subject's market. viewerId scopes
 * the sample to rows where the caller is manager, owner or creator; without it
 * the endpoint would leak other operators' rents.
 */
export async function loadAskingComps(subject: Rental, viewerId: string): Promise<AskingComp[]> {
  const range = bedroomRange(subject);
  const rows = await prisma.rental.findMany({
    where: {
      id: { not: subject.id },
      isActive: true,
      rent: { gt: 0 },
      propertyType: subject.propertyType,
      city: { equals: subject.city.trim(), mode: 'insensitive' },
      state: { equals: subject.state.trim(), mode: 'insensitive' },
      OR: [{ managerId: viewerId }, { ownerId: viewerId }, { createdById: viewerId }],
      ...(range ? { bedrooms: range } : {}),
    },
    select: { city: true, state: true, rent: true, size: true },
  });

  // Defensive re-check of the exact trimmed comparison; the WHERE clause
  // already matched case-insensitively.
  return rows.filter((row) => locationMatches(row, subject));
}

function monthsAgo(months: number): Date {
  const now = new Date();
  const target = new Date(now.getTime());
  const day = target.getDate();
  target.setDate(1);
  target.setMonth(target.getMonth() - months);
  const lastDayOfTargetMonth = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDayOfTargetMonth));
  return target;
}

/**
 * Leases the CALLER signed in the subject's market, inside the window. The
 * operator scope sits on the joined Rental, so a lease recorded by another
 * operator can never enter this series even when the unit next door matches.
 */
export async function loadAchievedComps(subject: Rental, viewerId: string): Promise<AchievedComp[]> {
  const range = bedroomRange(subject);
  const cutoff = monthsAgo(ACHIEVED_WINDOW_MONTHS);

  const rows = await prisma.lease.findMany({
    where: {
      rentAmount: { gt: 0 },
      startDate: { gte: cutoff },
      Rental: {
        id: { not: subject.id },
        propertyType: subject.propertyType,
        city: { equals: subject.city.trim(), mode: 'insensitive' },
        state: { equals: subject.state.trim(), mode: 'insensitive' },
        OR: [{ managerId: viewerId }, { ownerId: viewerId }, { createdById: viewerId }],
        ...(range ? { bedrooms: range } : {}),
      },
    },
    select: {
      rentAmount: true,
      Rental: { select: { city: true, state: true } },
    },
  });

  return rows
    .filter((row) => locationMatches(row.Rental, subject))
    .map((row) => ({ city: row.Rental.city, state: row.Rental.state, rentAmount: row.rentAmount }));
}

function computeRentPerSqft(comps: AskingComp[]): RentPerSqftStats | null {
  const values = comps
    .filter((comp) => comp.size !== null && comp.size > 0 && comp.rent > 0)
    .map((comp) => {
      const size = comp.size === null ? 0 : comp.size;
      return Math.round((comp.rent / size) * 100) / 100;
    });
  const series = computeSeries(values);
  // Same floor as the two rent series: a 1-2 observation "median" per sqft is
  // not a statistic worth printing.
  if (!series || series.sampleSize < MINIMUM_COMPARABLES) return null;
  return { sampleSize: series.sampleSize, median: series.median };
}

export function buildFilters(subject: Rental): MarketAnalysisFilters {
  return {
    city: subject.city.trim(),
    state: subject.state.trim(),
    propertyType: subject.propertyType,
    bedroomsMin: subject.bedrooms !== null ? subject.bedrooms - 1 : null,
    bedroomsMax: subject.bedrooms !== null ? subject.bedrooms + 1 : null,
    askingWindow: 'current listings',
    achievedWindowMonths: ACHIEVED_WINDOW_MONTHS,
  };
}

function toSubjectView(subject: Rental): MarketAnalysisSubject {
  return {
    rentalId: subject.id,
    city: subject.city,
    state: subject.state,
    propertyType: subject.propertyType,
    bedrooms: subject.bedrooms ?? null,
    bathrooms: subject.bathrooms ?? null,
    size: subject.size ?? null,
    rent: subject.rent,
    deposit: subject.deposit ?? null,
  };
}

// ---------------------------------------------------------------------------
// AI summary verification
// ---------------------------------------------------------------------------

function buildExcerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

function dedupe(findings: MarketGroundingViolation[]): MarketGroundingViolation[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = finding.code + '|' + finding.excerpt;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Every dollar amount the summary is allowed to repeat: observed figures only. */
export function collectAllowedMoney(facts: {
  subject: MarketAnalysisSubject;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
}): number[] {
  const allowed: number[] = [facts.subject.rent];
  if (facts.subject.deposit !== null) allowed.push(facts.subject.deposit);
  for (const series of [facts.asking, facts.achieved]) {
    if (!series) continue;
    allowed.push(series.median, series.p25, series.p75, series.min, series.max);
  }
  if (facts.rentPerSqft) allowed.push(facts.rentPerSqft.median);
  return allowed;
}

function moneyMatches(value: number, allowed: number[]): boolean {
  const cents = Math.round(value * 100);
  return allowed.some((candidate) => Math.round(candidate * 100) === cents);
}

interface ProhibitedPattern {
  pattern: RegExp;
  severity: MarketGroundingSeverity;
  rationale: string;
}

/**
 * Duplicated from the listing lexicon on purpose: the listing copy of that list
 * is private, and exporting it would couple two independent guards. Only the
 * claims the CMA contract names are enforced here.
 */
const PROHIBITED_CLAIMS: ProhibitedPattern[] = [
  {
    pattern: /\bsafe\s+neighbou?rhood\b/i,
    severity: 'HIGH',
    rationale:
      'A "safe neighborhood" claim is unverifiable and can imply steering by race or national origin.',
  },
  {
    pattern: /\b(?:great|best|top|excellent|highly[- ]rated)\s+(?:public\s+|local\s+|area\s+)?schools?\b/i,
    severity: 'HIGH',
    rationale:
      'School-quality claims cannot be verified from the observed rents and can steer families toward or away from neighborhoods.',
  },
  {
    pattern: /\bfamil(?:y|ies)[- ]friendly\b|\b(?:perfect|ideal|great|good)\s+for\s+famil(?:y|ies)\b|\bkid[- ]friendly\b/i,
    severity: 'HIGH',
    rationale:
      'Familial-status marketing can imply an exclusion of other household types under the Fair Housing Act.',
  },
  {
    pattern: /\bwalking\s+distance\b/i,
    severity: 'MEDIUM',
    rationale: '"Walking distance" is an unverifiable proximity claim; state a measured distance instead.',
  },
  {
    pattern: /\bexclusive\b/i,
    severity: 'MEDIUM',
    rationale:
      '"Exclusive" is an unverifiable status claim and can imply discriminatory selectivity.',
  },
];

/**
 * The comps are a snapshot, not a time series. A model that writes "the market
 * is rising" or "prices are up 5% year over year" has invented a trend from
 * static numbers, so the prose is rejected and replaced by the deterministic
 * text.
 */
const TREND_CLAIMS: ProhibitedPattern[] = [
  {
    pattern:
      /\b(?:the\s+)?market\s+(?:is|was|has\s+been|remains?)\s+(?:rising|up|increasing|growing|strong|heating\s+up|softening|declining|falling|down|cooling)\b/i,
    severity: 'HIGH',
    rationale: 'The comps are a single snapshot with no time series, so a market-direction claim is invented.',
  },
  {
    pattern:
      /\b(?:rents?|prices?|values?)\s+(?:are|is|have\s+been|has\s+been|were)\s+(?:rising|up|increasing|growing|declining|falling|down|decreasing|softening|surging|climbing)\b/i,
    severity: 'HIGH',
    rationale: 'A rent/price direction claim cannot be derived from a single snapshot.',
  },
  {
    pattern:
      /\b(?:rents?|prices?|values?)\s+(?:rose|fell|increased|decreased|climbed|dropped|jumped|slipped)\b/i,
    severity: 'HIGH',
    rationale: 'A past price movement cannot be derived from a single snapshot.',
  },
  {
    pattern: /\b(?:rising|falling|increasing|decreasing)\s+(?:rents?|prices?|demand|market|values?)\b/i,
    severity: 'HIGH',
    rationale: 'A directional claim about rents or demand is not in the computed facts.',
  },
  {
    pattern: /\b(?:up|down)\s+\d+(?:\.\d+)?\s*%\b/i,
    severity: 'HIGH',
    rationale: 'A percentage move over time is not in the computed facts (a comparison to the median is allowed).',
  },
  {
    pattern: /\b(?:year[- ]over[- ]year|yoy|month[- ]over[- ]month|mom)\b/i,
    severity: 'HIGH',
    rationale: 'The comps have no time series, so no year-over-year or month-over-month change exists.',
  },
  {
    pattern: /\btrend(?:ing|s)?\s+(?:up|upward|down|downward|higher|lower)\b/i,
    severity: 'HIGH',
    rationale: 'A trend claim is not supported by a single snapshot.',
  },
  {
    pattern: /\b(?:demand|market)\s+(?:is\s+)?(?:high|strong|increasing|growing|outpacing|tight)\b/i,
    severity: 'HIGH',
    rationale: 'Demand strength is not observed by this dataset.',
  },
  {
    pattern: /\bappreciat(?:e|es|ing|ion)\b/i,
    severity: 'HIGH',
    rationale: 'Appreciation is a trend claim that a single snapshot cannot support.',
  },
];

/**
 * Verify model prose against the computed facts and the compliance rule sets.
 *
 * Returns only blocking findings (HIGH/MEDIUM). LOW/lexicon warnings are not
 * returned: the CMA has no warning channel and a warning must not silently
 * degrade the prose.
 */
export function verifyMarketSummary(text: string, allowedMoney: number[]): MarketGroundingViolation[] {
  const violations: MarketGroundingViolation[] = [];

  // 1. Every dollar amount must be one the platform actually computed.
  const moneyPattern = /\$\s*([\d,]+(?:\.\d+)?)/g;
  let moneyMatch: RegExpExecArray | null;
  while ((moneyMatch = moneyPattern.exec(text)) !== null) {
    const value = Number(moneyMatch[1].replace(/,/g, ''));
    if (!Number.isFinite(value) || !moneyMatches(value, allowedMoney)) {
      violations.push({
        code: 'NUMBER_NOT_IN_FACTS',
        severity: 'HIGH',
        excerpt: buildExcerpt(text, moneyMatch.index, moneyMatch[0].length),
        rationale:
          'The summary states "' +
          moneyMatch[0] +
          '", which is not one of the observed rents/statistics supplied to the model.',
      });
    }
  }

  // 2. The fair-housing rule set shared with ComplianceScan.
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (!match || match.index === undefined) continue;
    if (rule.severity !== 'HIGH' && rule.severity !== 'MEDIUM') continue;
    violations.push({
      code: 'FAIR_HOUSING_VIOLATION',
      severity: rule.severity,
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: rule.rationale + ' (rule: ' + rule.code + ')',
    });
  }

  // 3. Unverifiable / exclusionary marketing claims.
  for (const claim of PROHIBITED_CLAIMS) {
    const match = claim.pattern.exec(text);
    if (!match || match.index === undefined) continue;
    violations.push({
      code: 'PROHIBITED_CLAIM',
      severity: claim.severity,
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: claim.rationale,
    });
  }

  // 4. Trend claims, which the one-snapshot dataset cannot support.
  for (const claim of TREND_CLAIMS) {
    const match = claim.pattern.exec(text);
    if (!match || match.index === undefined) continue;
    violations.push({
      code: 'PROHIBITED_TREND_CLAIMS',
      severity: claim.severity,
      excerpt: buildExcerpt(text, match.index, match[0].length),
      rationale: claim.rationale,
    });
  }

  return dedupe(violations);
}

// ---------------------------------------------------------------------------
// Deterministic summary (the fallback that always ships with the numbers)
// ---------------------------------------------------------------------------

function subjectComparison(rent: number, median: number, label: string): string {
  if (median <= 0) return 'This unit lists at ' + formatMoney(rent) + '.';
  const percent = ((rent - median) / median) * 100;
  const rounded = Math.round(Math.abs(percent) * 10) / 10;
  if (rounded < 0.05) {
    return 'This unit lists at ' + formatMoney(rent) + ', in line with the ' + label + '.';
  }
  const direction = percent > 0 ? 'above' : 'below';
  return (
    'This unit lists at ' +
    formatMoney(rent) +
    ', ' +
    rounded.toFixed(1) +
    '% ' +
    direction +
    ' the ' +
    label +
    '.'
  );
}

function seriesPhrase(stats: MarketSeriesStats): string {
  return formatMoney(stats.min) + '–' + formatMoney(stats.max);
}

/**
 * The 200 body's prose when no verified model text exists. It only reads numbers
 * out of the computed statistics, so it cannot state a figure the platform did
 * not observe and cannot claim a trend.
 */
export function buildDeterministicSummary(facts: {
  subject: MarketAnalysisSubject;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
}): string {
  const subject = facts.subject;
  const propertyLabel = subject.propertyType.toLowerCase();
  const parts: string[] = [];

  if (facts.asking) {
    parts.push(
      facts.asking.sampleSize +
        ' active comparable ' +
        bedroomLabel(subject.bedrooms) +
        ' ' +
        propertyLabel +
        's in ' +
        subject.city +
        ', ' +
        subject.state +
        ' list at a median of ' +
        formatMoney(facts.asking.median) +
        ' (range ' +
        seriesPhrase(facts.asking) +
        ').'
    );
    parts.push(subjectComparison(subject.rent, facts.asking.median, 'median'));
  } else if (facts.achieved) {
    parts.push(
      'No active comparable listings matched this unit. ' +
        facts.achieved.sampleSize +
        ' signed leases in the last ' +
        ACHIEVED_WINDOW_MONTHS +
        ' months provide the available evidence: a median of ' +
        formatMoney(facts.achieved.median) +
        ' (range ' +
        seriesPhrase(facts.achieved) +
        ').'
    );
    parts.push(subjectComparison(subject.rent, facts.achieved.median, 'signed-lease median'));
  }

  if (facts.asking && facts.achieved) {
    parts.push(
      'Signed leases in the last ' +
        ACHIEVED_WINDOW_MONTHS +
        ' months (' +
        facts.achieved.sampleSize +
        ') have a median of ' +
        formatMoney(facts.achieved.median) +
        '.'
    );
  }

  if (facts.rentPerSqft) {
    parts.push(
      'Active listings with a recorded size have a median of ' +
        formatMoney(facts.rentPerSqft.median) +
        ' per square foot (' +
        facts.rentPerSqft.sampleSize +
        ' of them).'
    );
  }

  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

function seriesPromptLine(label: string, stats: MarketSeriesStats | null): string {
  if (!stats) return '- ' + label + ': unavailable (fewer than 3 observations).';
  return (
    '- ' +
    label +
    ': n=' +
    stats.sampleSize +
    ', median ' +
    formatMoney(stats.median) +
    ', p25 ' +
    formatMoney(stats.p25) +
    ', p75 ' +
    formatMoney(stats.p75) +
    ', min ' +
    formatMoney(stats.min) +
    ', max ' +
    formatMoney(stats.max) +
    '.'
  );
}

function factLines(facts: {
  subject: MarketAnalysisSubject;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
}): string[] {
  const subject = facts.subject;
  const lines: string[] = [];
  const bedrooms = subject.bedrooms === null ? 'bedroom count not recorded' : subject.bedrooms + '-bedroom';
  const bathrooms = subject.bathrooms === null ? '' : ', ' + subject.bathrooms + '-bathroom';
  const size = subject.size === null ? '' : ', ' + subject.size + ' sq ft';
  lines.push(
    '- Subject: ' +
      bedrooms +
      bathrooms +
      size +
      ', ' +
      subject.propertyType.toLowerCase() +
      ' in ' +
      subject.city +
      ', ' +
      subject.state +
      ', listed at ' +
      formatMoney(subject.rent) +
      ' per month' +
      (subject.deposit === null ? ' (no deposit recorded)' : ', deposit ' + formatMoney(subject.deposit)) +
      '.'
  );
  lines.push(seriesPromptLine('Active comparable listings (asking, current)', facts.asking));
  lines.push(seriesPromptLine('Signed leases (achieved, last 24 months)', facts.achieved));
  lines.push(
    facts.rentPerSqft
      ? '- Rent per square foot (active listings): median ' +
          formatMoney(facts.rentPerSqft.median) +
          ', n=' +
          facts.rentPerSqft.sampleSize +
          '.'
      : '- Rent per square foot (active listings): unavailable.'
  );
  return lines;
}

function buildMarketSummaryPrompt(facts: {
  subject: MarketAnalysisSubject;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
}): string {
  return [
    'You are writing a short market summary for a property manager who is pricing a rental.',
    'Use ONLY the figures in the FACTS block below. Do not invent, estimate, project, extrapolate, or round to a figure that is not listed.',
    'Do not state any dollar amount that is not in the FACTS block.',
    'Do not describe a market trend or direction (rising, falling, increasing demand, year-over-year change, appreciation): these comps are one snapshot with no time series.',
    'Do not describe the neighborhood as safe or quiet, do not mention schools, do not say who the home is perfect for, and do not use the words "walking distance" or "exclusive".',
    'Return 2-4 sentences of plain prose with no headings, bullet points, or quotation marks.',
    '',
    'FACTS:',
    ...factLines(facts),
  ].join('\n');
}

function buildRepairPrompt(
  facts: {
    subject: MarketAnalysisSubject;
    asking: MarketSeriesStats | null;
    achieved: MarketSeriesStats | null;
    rentPerSqft: RentPerSqftStats | null;
  },
  previousText: string,
  violations: MarketGroundingViolation[]
): string {
  const problems = violations
    .map(
      (violation, index) =>
        index + 1 + '. [' + violation.code + '] ' + violation.rationale + ' Excerpt: ' + violation.excerpt
    )
    .join('\n');

  return [
    'You previously wrote the market summary below. It failed factual and compliance checks against the computed statistics.',
    'Rewrite it so that it uses ONLY the figures in the FACTS block and removes every problem. Do not add new figures or claims.',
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
    'Return 2-4 sentences of plain prose with no headings, bullet points, or quotation marks.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export type MarketAnalysisAuditAction = 'MARKET_ANALYSIS_GENERATED' | 'MARKET_ANALYSIS_REFUSED';

export interface MarketAnalysisAuditInput {
  rentalId: string;
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  action: MarketAnalysisAuditAction;
  severity: AuditSeverity;
  details: Record<string, unknown>;
}

/**
 * Record the outcome as an AuditEntry.
 *
 * Prefers auditService.logComplianceAction and falls back to a direct
 * prisma.auditEntry.create, because the Jest setup mocks audit.service down to
 * three methods (no logComplianceAction) and because a degraded audit service
 * must not turn a computed CMA into a 500.
 */
export async function writeMarketAnalysisAudit(input: MarketAnalysisAuditInput): Promise<void> {
  const writer = (
    auditService as unknown as {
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
    }
  ).logComplianceAction;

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
        'Rental',
        input.rentalId,
        ComplianceType.AI_DISCLOSURE,
        input.details,
        {
          severity: input.severity,
          actionType: input.action,
          correlationId: input.rentalId,
          entitySubType: 'CMA',
        }
      );
      return;
    } catch (error) {
      console.error('Failed to write market-analysis audit entry via auditService:', error);
    }
  }

  try {
    await prisma.auditEntry.create({
      data: {
        userId: input.userId,
        action: input.action,
        entityType: 'Rental',
        entityId: input.rentalId,
        details: input.details as unknown as Prisma.InputJsonValue,
        complianceType: ComplianceType.AI_DISCLOSURE,
        severity: input.severity,
        correlationId: input.rentalId,
        actionType: input.action,
        entitySubType: 'CMA',
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
      },
    });
  } catch (error) {
    console.error('Failed to write market-analysis audit entry:', error);
  }
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

const SUMMARY_MAX_CHARS = 900;

interface SummaryFacts {
  subject: MarketAnalysisSubject;
  asking: MarketSeriesStats | null;
  achieved: MarketSeriesStats | null;
  rentPerSqft: RentPerSqftStats | null;
}

export class MarketAnalysisService {
  /**
   * Compute the table, then try (at most twice) to get verified prose for it.
   * The table is returned in every non-refusal outcome; the prose never blocks
   * it and the request never 422s.
   *
   * viewerId scopes both comps series to rentals the caller operates. A series
   * with fewer than three observations is returned as null (and explained in
   * notes) rather than with a percentile computed from one or two rents; the
   * refusal path only fires when BOTH series are below the floor.
   */
  async analyze(rentalId: string, viewerId: string): Promise<MarketAnalysisOutcome> {
    const subject = await prisma.rental.findUnique({ where: { id: rentalId } });
    if (!subject) throw new MarketAnalysisNotFoundError();

    const filters = buildFilters(subject);
    const [askingComps, achievedComps] = await Promise.all([
      loadAskingComps(subject, viewerId),
      loadAchievedComps(subject, viewerId),
    ]);

    const askingSeries = computeSeries(askingComps.map((comp) => comp.rent));
    const achievedSeries = computeSeries(achievedComps.map((comp) => comp.rentAmount));

    const askingSampleSize = askingSeries ? askingSeries.sampleSize : 0;
    const achievedSampleSize = achievedSeries ? achievedSeries.sampleSize : 0;

    // A 1- or 2-observation series has no defensible median: printing one would
    // reintroduce exactly the estimate-from-two-comps the refusal exists to
    // prevent. The raw count survives in the refusal body and the notes, so an
    // empty column is explainable instead of mysterious.
    const asking =
      askingSeries && askingSeries.sampleSize >= MINIMUM_COMPARABLES ? askingSeries : null;
    const achieved =
      achievedSeries && achievedSeries.sampleSize >= MINIMUM_COMPARABLES ? achievedSeries : null;

    if (!asking && !achieved) {
      // The best evidence available is the larger of the two undersized series.
      throw new InsufficientComparablesError(
        Math.max(askingSampleSize, achievedSampleSize),
        filters,
        askingSampleSize,
        achievedSampleSize
      );
    }

    const rentPerSqft = computeRentPerSqft(askingComps);
    const notes: string[] = [];
    if (!asking) {
      notes.push(
        'Only ' +
          askingSampleSize +
          ' active comparable listings matched this unit, below the ' +
          MINIMUM_COMPARABLES +
          ' required, so no asking figure is shown.'
      );
    }
    if (!achieved) {
      notes.push(
        'Only ' +
          achievedSampleSize +
          ' signed leases from the last ' +
          ACHIEVED_WINDOW_MONTHS +
          ' months matched this unit, below the ' +
          MINIMUM_COMPARABLES +
          ' required, so no achieved figure is shown.'
      );
    }
    if (asking && !rentPerSqft) {
      notes.push(
        'Fewer than ' +
          MINIMUM_COMPARABLES +
          ' active comparables recorded a size, so no rent-per-square-foot figure is shown.'
      );
    }

    const facts: SummaryFacts = {
      subject: toSubjectView(subject),
      asking,
      achieved,
      rentPerSqft,
    };

    const { summary, modelCalled } = await this.buildSummary(facts, notes);

    return {
      analysis: {
        subject: facts.subject,
        filters,
        asking,
        achieved,
        rentPerSqft,
        summary,
        notes,
      },
      modelCalled,
    };
  }

  private async buildSummary(
    facts: SummaryFacts,
    notes: string[]
  ): Promise<{ summary: MarketAnalysisSummary; modelCalled: boolean }> {
    const fallbackText = buildDeterministicSummary(facts);
    const allowedMoney = collectAllowedMoney(facts);

    let attempts = 0;
    let modelCalled = false;
    let lastViolations: MarketGroundingViolation[] = [];

    try {
      modelCalled = true;
      attempts = 1;
      let text = await this.callModel(buildMarketSummaryPrompt(facts));
      lastViolations = verifyMarketSummary(text, allowedMoney);

      if (lastViolations.length > 0) {
        attempts = 2;
        text = await this.callModel(buildRepairPrompt(facts, text, lastViolations));
        lastViolations = verifyMarketSummary(text, allowedMoney);
      }

      if (lastViolations.length === 0) {
        return {
          summary: {
            text,
            source: 'MODEL',
            grounding: {
              version: MARKET_ANALYSIS_VERSION,
              passed: true,
              attempts,
              violations: [],
            },
          },
          modelCalled,
        };
      }

      notes.push(
        'The AI summary failed verification, so the text was generated deterministically from the computed statistics.'
      );
      return {
        summary: {
          text: fallbackText,
          source: 'DETERMINISTIC',
          grounding: {
            version: MARKET_ANALYSIS_VERSION,
            passed: false,
            attempts,
            violations: lastViolations,
          },
        },
        modelCalled,
      };
    } catch (error) {
      // The provider message may contain prompt text or upstream detail, so it
      // is logged server-side and never echoed into the response.
      console.error('Market-analysis summary generation failed:', error);
      notes.push(
        'The AI summary was unavailable, so the text was generated deterministically from the computed statistics.'
      );
      const violations: MarketGroundingViolation[] = [
        ...lastViolations,
        {
          code: 'MODEL_ERROR',
          severity: 'HIGH',
          excerpt: '',
          rationale:
            'The AI provider call failed, so the summary was generated deterministically from the statistics.',
        },
      ];
      return {
        summary: {
          text: fallbackText,
          source: 'DETERMINISTIC',
          grounding: {
            version: MARKET_ANALYSIS_VERSION,
            passed: false,
            attempts: Math.max(attempts, 1),
            violations,
          },
        },
        modelCalled,
      };
    }
  }

  private async callModel(prompt: string): Promise<string> {
    const response = await aiService.generateText({ text: prompt, maxLength: SUMMARY_MAX_CHARS });
    const text = typeof response?.text === 'string' ? response.text.trim() : '';
    if (text.length === 0) {
      throw new Error('AI provider returned an empty market summary');
    }
    return text;
  }
}

export const marketAnalysisService = new MarketAnalysisService();
