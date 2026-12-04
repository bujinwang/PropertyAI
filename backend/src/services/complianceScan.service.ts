import { ComplianceScanStatus, FairHousingFlagStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';

export type ScanSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface ScanRule {
  code: string;
  severity: ScanSeverity;
  pattern: RegExp;
  rationale: string;
}

export interface ScanIssue {
  code: string;
  severity: ScanSeverity;
  field: string;
  excerpt: string;
  rationale: string;
}

/**
 * Version stamped into every ComplianceScan.issues payload so a past scan can
 * be explained against the exact rule set that produced it.
 */
export const RULES_VERSION = '1.0.0';

/**
 * Explicit, data-driven fair-housing / ADA rule set for listing copy.
 *
 * Deliberately narrow: each pattern targets an exclusionary phrase, not a
 * topic. In particular "no pets" is legitimate and is NOT matched here; only
 * service/assistance animals (a disability accommodation) are flagged.
 */
export const RULES: ScanRule[] = [
  {
    code: 'FAMILIAL_STATUS_EXCLUSION',
    severity: 'HIGH',
    pattern:
      /\b(?:no\s+(?:children|kids|families)|adults?\s+only|(?:couples|singles)\s+only|not\s+suitable\s+for\s+(?:children|families))\b/i,
    rationale:
      'Excluding families with children is familial-status discrimination under the Fair Housing Act (42 U.S.C. § 3604(c)).',
  },
  {
    code: 'SOURCE_OF_INCOME_DISCRIMINATION',
    severity: 'HIGH',
    pattern:
      /\b(?:no\s+(?:section\s*8|vouchers?|housing\s+(?:choice\s+)?vouchers?|housing\s+assistance)|section\s*8\s+(?:not\s+(?:accepted|allowed)|need\s+not\s+apply)|vouchers?\s+(?:not\s+(?:accepted|allowed|permitted)))\b/i,
    rationale:
      'Refusing applicants who use Section 8 or housing vouchers is source-of-income discrimination.',
  },
  {
    code: 'NATIONAL_ORIGIN_RELIGION_STEERING',
    severity: 'HIGH',
    pattern:
      /\b(?:no\s+(?:immigrants?|foreigners?|muslims?|jews?|christians?|asians?|hispanics?)|(?:americans?|christians?|muslims?|jews?|whites?|blacks?)\s+only|english\s+only|must\s+speak\s+english|no\s+spanish)\b/i,
    rationale:
      'Steering or excluding applicants by national origin or religion violates the Fair Housing Act.',
  },
  {
    code: 'DISABILITY_ADA_EXCLUSION',
    severity: 'HIGH',
    pattern:
      /\b(?:no\s+(?:wheelchairs?|handicap(?:ped)?|disabled\s+(?:people|persons?|tenants?|applicants?)|service\s+animals?|assistance\s+animals?|emotional\s+support\s+animals?)|must\s+be\s+able[- ]bodied|able[- ]bodied\s+(?:tenants?|applicants?)?\s*only|no\s+reasonable\s+accommodations?)\b/i,
    rationale:
      'Excluding people with disabilities, wheelchair users, or service/assistance animals violates the Fair Housing Act and the ADA.',
  },
  {
    code: 'EMPLOYMENT_REQUIREMENT',
    severity: 'MEDIUM',
    pattern:
      /\b(?:must\s+be\s+employed|must\s+have\s+a\s+job|employment\s+(?:is\s+)?required|no\s+unemployed|steady\s+employment\s+required)\b/i,
    rationale:
      'A blanket employment requirement can screen out otherwise qualified applicants; review it for disparate impact and prefer income-based criteria.',
  },
];

/**
 * Free-text Rental columns that carry listing copy. Only columns that exist on
 * the model are read here (title, description, leaseTerms).
 */
const TEXT_FIELDS = ['title', 'description', 'leaseTerms'] as const;

function buildExcerpt(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  const excerpt = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

export class ComplianceScanService {
  /**
   * Scan a rental's listing copy against {@link RULES}.
   *
   * Persists a ComplianceScan whose issues payload is
   * `{ issues, rulesVersion }`. A scan with any HIGH/MEDIUM issue is FAILED and
   * writes one OPEN FairHousingFlag per issue; otherwise it is PASSED.
   */
  async runScan(rentalId: string, scanType = 'LISTING_TEXT', scannedById?: string) {
    const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
    if (!rental) {
      throw new Error('Rental not found');
    }

    const issues: ScanIssue[] = [];

    for (const field of TEXT_FIELDS) {
      const text = rental[field];
      if (typeof text !== 'string' || text.trim() === '') continue;

      for (const rule of RULES) {
        const match = text.match(rule.pattern);
        if (!match || match.index === undefined) continue;

        issues.push({
          code: rule.code,
          severity: rule.severity,
          field,
          excerpt: buildExcerpt(text, match.index, match[0].length),
          rationale: rule.rationale,
        });
      }
    }

    const failed = issues.some((issue) => issue.severity === 'HIGH' || issue.severity === 'MEDIUM');
    const status = failed ? ComplianceScanStatus.FAILED : ComplianceScanStatus.PASSED;

    return prisma.$transaction(async (tx) => {
      const scan = await tx.complianceScan.create({
        data: {
          rentalId,
          scanType,
          status,
          issues: { issues, rulesVersion: RULES_VERSION } as unknown as Prisma.InputJsonValue,
          scannedById,
        },
      });

      if (failed) {
        await tx.fairHousingFlag.createMany({
          data: issues.map((issue) => ({
            rentalId,
            flagType: issue.code,
            severity: issue.severity,
            description: issue.rationale + ' Matched "' + issue.excerpt + '" in ' + issue.field + '.',
            evidenceJson: issue as unknown as Prisma.InputJsonValue,
            status: FairHousingFlagStatus.OPEN,
          })),
        });
      }

      return scan;
    });
  }

  /**
   * Scans for one rental, newest first. ComplianceScan has no timestamp column,
   * so the cuid primary key (which embeds creation time) is the ordering key.
   */
  async listScans(rentalId: string) {
    return prisma.complianceScan.findMany({
      where: { rentalId },
      orderBy: { createdAt: 'desc' },
      include: {
        ScannedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
  }

  /**
   * Flags raised for one rental, optionally filtered by status, newest first.
   */
  async listFlags(rentalId: string, status?: FairHousingFlagStatus) {
    return prisma.fairHousingFlag.findMany({
      where: { rentalId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        ResolvedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
  }

  /**
   * Mark a flag RESOLVED and stamp who resolved it. An optional note is stored
   * alongside the original evidence (there is no dedicated note column) so the
   * remediation rationale survives with the flag.
   */
  async resolveFlag(flagId: string, resolvedById: string, note?: string) {
    const flag = await prisma.fairHousingFlag.findUnique({ where: { id: flagId } });
    if (!flag) {
      throw new Error('Flag not found');
    }

    const resolvedAt = new Date();
    const trimmedNote = note?.trim();

    let evidenceJson: Prisma.InputJsonValue | undefined;
    if (trimmedNote) {
      const original =
        flag.evidenceJson && typeof flag.evidenceJson === 'object' && !Array.isArray(flag.evidenceJson)
          ? (flag.evidenceJson as Record<string, unknown>)
          : { evidence: flag.evidenceJson };
      evidenceJson = {
        ...original,
        resolution: {
          note: trimmedNote,
          resolvedById,
          resolvedAt: resolvedAt.toISOString(),
        },
      } as Prisma.InputJsonValue;
    }

    return prisma.fairHousingFlag.update({
      where: { id: flagId },
      data: {
        status: FairHousingFlagStatus.RESOLVED,
        resolvedById,
        resolvedAt,
        ...(evidenceJson !== undefined ? { evidenceJson } : {}),
      },
      include: {
        ResolvedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
  }
}

export const complianceScanService = new ComplianceScanService();
