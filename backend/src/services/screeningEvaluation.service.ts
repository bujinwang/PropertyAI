import type { ScreeningCriteria } from '@prisma/client';

/**
 * Deterministic screening worksheet.
 *
 * This is deliberately NOT a risk score and NOT an adverse-decision engine.
 * It compares the facts present on a consumer report against the written,
 * versioned criteria the applicant was measured under, and reports what it
 * could and could not evaluate. Every outcome is advisory: the human decision
 * is recorded separately, and nothing here writes Application.status.
 *
 * The worksheet is snapshotted onto ScreeningDecisionRecord.evaluation at the
 * moment a human decides, so later rule changes cannot rewrite history.
 */

export const SCREENING_EVALUATION_VERSION = '1.0.0';
export const MINIMUM_FAIR_HOUSING_COHORT = 5;

export type ScreeningFactorStatus = 'PASS' | 'FAIL' | 'REVIEW' | 'UNKNOWN' | 'NOT_APPLICABLE';
export type ScreeningRecommendation =
  | 'MEETS_CRITERIA'
  | 'MANUAL_REVIEW'
  | 'INSUFFICIENT_DATA'
  | 'NO_WRITTEN_CRITERIA';

export interface ScreeningAdverseReason {
  code: string;
  label: string;
  detail: string;
}

export interface ScreeningFactor {
  code: string;
  label: string;
  status: ScreeningFactorStatus;
  observed: string | number | boolean | null;
  threshold: string | number | null;
  detail: string;
  adverseReason?: ScreeningAdverseReason;
}

export interface ScreeningEvaluation {
  version: string;
  evaluatedAt: string;
  criteria: {
    id: string;
    version: number;
    minCreditScore: number | null;
    maxRentToIncome: number | null;
    maxEvictions: number | null;
    criminalPolicy: string | null;
    incomeVerifiedBy: string | null;
  };
  rent: number | null;
  monthlyIncome: number | null;
  criminalHistoryPresent: boolean;
  recommendation: ScreeningRecommendation;
  factors: ScreeningFactor[];
  adverseReasons: ScreeningAdverseReason[];
  missingFacts: string[];
  note: string;
}

export interface ScreeningEvaluationInput {
  score: number | null;
  creditSummary: unknown;
  criminalRecords: unknown;
  evictionRecords: unknown;
  criteria: Pick<
    ScreeningCriteria,
    | 'id'
    | 'version'
    | 'minCreditScore'
    | 'maxRentToIncome'
    | 'maxEvictions'
    | 'criminalPolicy'
    | 'incomeVerifiedBy'
    | 'petPolicy'
    | 'occupancyStandard'
  >;
  rent: number | null;
}

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(/[$,]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
};

const pickNumber = (source: JsonRecord | null, keys: string[]): number | null => {
  if (!source) return null;
  for (const key of keys) {
    const value = toNumber(source[key]);
    if (value !== null) return value;
  }
  return null;
};

const toBoolean = (value: unknown): boolean | null => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', 'verified', 'complete', 'completed'].includes(normalized)) return true;
    if (['false', 'no', 'unverified', 'pending', 'incomplete'].includes(normalized)) return false;
  }
  return null;
};

const CLEAR_STATUS = /^(clear|none|no_records|no records|empty|no_history|no history)$/i;

/**
 * Count records in the shapes CRAs commonly return: an array, an object with a
 * records/items array, or a summary count. Returns null when the report carries
 * no readable count — which is different from zero.
 */
export const countReportRecords = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length;
  if (!isRecord(value)) return null;

  for (const key of ['records', 'items', 'entries', 'results']) {
    const nested = value[key];
    if (Array.isArray(nested)) return nested.length;
  }

  const count = pickNumber(value, ['count', 'total', 'recordCount', 'record_count']);
  if (count !== null) return Math.max(0, Math.trunc(count));

  if (toBoolean(value.hasRecords) === false) return 0;
  if (typeof value.status === 'string' && CLEAR_STATUS.test(value.status.trim())) return 0;

  return null;
};

const readCreditSummary = (creditSummary: unknown): JsonRecord | null =>
  isRecord(creditSummary) ? creditSummary : null;

const readMonthlyIncome = (summary: JsonRecord | null): number | null => {
  if (!summary) return null;
  const direct = pickNumber(summary, [
    'monthlyIncome',
    'monthly_income',
    'incomeMonthly',
    'income',
  ]);
  if (direct !== null) return direct;
  const annual = pickNumber(summary, ['annualIncome', 'annual_income']);
  return annual === null ? null : annual / 12;
};

const readEmploymentVerified = (summary: JsonRecord | null): boolean | null => {
  if (!summary) return null;
  for (const key of ['employmentVerified', 'employment_verified', 'incomeVerified', 'income_verified']) {
    const parsed = toBoolean(summary[key]);
    if (parsed !== null) return parsed;
  }
  const verification = summary.verification;
  if (isRecord(verification)) {
    for (const key of ['employment', 'income', 'employmentVerified']) {
      const parsed = toBoolean(verification[key]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
};

const money = (value: number): string =>
  '$' + value.toLocaleString('en-US', { maximumFractionDigits: 0 });

const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Evaluate one report against one criteria version. Pure and deterministic:
 * the same inputs always produce the same worksheet.
 */
export function evaluateScreeningReport(input: ScreeningEvaluationInput): ScreeningEvaluation {
  const { criteria } = input;
  const summary = readCreditSummary(input.creditSummary);
  const monthlyIncome = readMonthlyIncome(summary);
  const employmentVerified = readEmploymentVerified(summary);

  const evictionCount =
    pickNumber(summary, ['evictionCount', 'eviction_count']) ??
    countReportRecords(input.evictionRecords);
  const criminalCount =
    pickNumber(summary, ['criminalRecordCount', 'criminal_record_count', 'criminalCount']) ??
    countReportRecords(input.criminalRecords);
  const criminalHistoryPresent =
    criminalCount === null
      ? input.criminalRecords !== null && input.criminalRecords !== undefined
      : criminalCount > 0;

  const factors: ScreeningFactor[] = [];
  const missingFacts: string[] = [];

  if (criteria.minCreditScore !== null && criteria.minCreditScore !== undefined) {
    const threshold = criteria.minCreditScore;
    if (input.score === null || input.score === undefined) {
      missingFacts.push('Credit score was not present on the report.');
      factors.push({
        code: 'CREDIT_SCORE',
        label: 'Credit score',
        status: 'UNKNOWN',
        observed: null,
        threshold,
        detail: 'The report did not include a credit score. Verify it manually before deciding.',
      });
    } else {
      const passed = input.score >= threshold;
      factors.push({
        code: 'CREDIT_SCORE',
        label: 'Credit score',
        status: passed ? 'PASS' : 'FAIL',
        observed: input.score,
        threshold,
        detail: passed
          ? 'Reported score ' + input.score + ' meets the published minimum of ' + threshold + '.'
          : 'Reported score ' + input.score + ' is below the published minimum of ' + threshold + '.',
        adverseReason: passed
          ? undefined
          : {
              code: 'CREDIT_SCORE_BELOW_MINIMUM',
              label: 'Credit score below the published minimum',
              detail: 'Reported ' + input.score + '; minimum ' + threshold + '.',
            },
      });
    }
  }

  if (criteria.maxRentToIncome !== null && criteria.maxRentToIncome !== undefined) {
    const threshold = criteria.maxRentToIncome;
    const rent = input.rent;
    if (!rent || rent <= 0) {
      missingFacts.push('The rental does not have a monthly rent on record, so rent-to-income cannot be computed.');
      factors.push({
        code: 'RENT_TO_INCOME',
        label: 'Rent-to-income',
        status: 'UNKNOWN',
        observed: null,
        threshold,
        detail: 'The rental has no monthly rent on record; this factor cannot be computed.',
      });
    } else if (monthlyIncome === null || monthlyIncome <= 0) {
      missingFacts.push('Monthly income was not present on the report or was not positive.');
      factors.push({
        code: 'RENT_TO_INCOME',
        label: 'Rent-to-income',
        status: 'UNKNOWN',
        observed: null,
        threshold,
        detail:
          'The report did not include a positive monthly income. Verify income manually against the published maximum rent-to-income ratio of ' +
          threshold +
          '.',
      });
    } else {
      // The field is a MAXIMUM share of income spent on rent (0.30 = 30%), not
      // an income multiple. Compare rent / income against it, so a low-income
      // applicant fails rather than passes.
      //
      // Decide on the unrounded ratio: rounding 0.3004 to 0.30 first would
      // silently let a household over the published maximum pass.
      const rawRatio = rent / monthlyIncome;
      const ratio = round2(rawRatio);
      const passed = rawRatio <= threshold;
      const shownRatio =
        !passed && rawRatio !== ratio ? rawRatio.toFixed(4) : ratio.toFixed(2);
      factors.push({
        code: 'RENT_TO_INCOME',
        label: 'Rent-to-income',
        status: passed ? 'PASS' : 'FAIL',
        observed: ratio,
        threshold,
        detail:
          money(rent) +
          ' rent / ' +
          money(monthlyIncome) +
          ' monthly income = ' +
          shownRatio +
          ' (maximum ' +
          threshold +
          ').',
        adverseReason: passed
          ? undefined
          : {
              code: 'RENT_TO_INCOME_ABOVE_MAXIMUM',
              label: 'Rent exceeds the published rent-to-income standard',
              detail:
                'Rent is ' +
                ratio.toFixed(2) +
                ' of verified monthly income; the published maximum is ' +
                threshold +
                '.',
            },
      });
    }
  }

  if (criteria.maxEvictions !== null && criteria.maxEvictions !== undefined) {
    const threshold = criteria.maxEvictions;
    if (evictionCount === null) {
      missingFacts.push('Eviction history was not present on the report.');
      factors.push({
        code: 'EVICTIONS',
        label: 'Eviction history',
        status: 'UNKNOWN',
        observed: null,
        threshold,
        detail: 'The report did not include a readable eviction count. Review the report manually.',
      });
    } else {
      const passed = evictionCount <= threshold;
      factors.push({
        code: 'EVICTIONS',
        label: 'Eviction history',
        status: passed ? 'PASS' : 'FAIL',
        observed: evictionCount,
        threshold,
        detail: passed
          ? evictionCount + ' reported eviction(s) is within the maximum of ' + threshold + '.'
          : evictionCount + ' reported eviction(s) exceeds the maximum of ' + threshold + '.',
        adverseReason: passed
          ? undefined
          : {
              code: 'EVICTIONS_EXCEED_MAXIMUM',
              label: 'Eviction history exceeds the published maximum',
              detail: evictionCount + ' reported; maximum ' + threshold + '.',
            },
      });
    }
  }

  if (criteria.criminalPolicy || criminalHistoryPresent) {
    if (criminalCount === null) {
      missingFacts.push('Criminal history could not be counted from the report.');
      factors.push({
        code: 'CRIMINAL_RECORD',
        label: 'Criminal history',
        status: 'UNKNOWN',
        observed: null,
        threshold: criteria.criminalPolicy ?? null,
        detail:
          'Criminal-history data is present but its count could not be read. Review the report and write an individualized assessment before relying on it.',
      });
    } else if (criminalCount === 0) {
      factors.push({
        code: 'CRIMINAL_RECORD',
        label: 'Criminal history',
        status: 'PASS',
        observed: 0,
        threshold: criteria.criminalPolicy ?? null,
        detail: 'No criminal records were reported.',
      });
    } else {
      factors.push({
        code: 'CRIMINAL_RECORD',
        label: 'Criminal history',
        status: 'REVIEW',
        observed: criminalCount,
        threshold: criteria.criminalPolicy ?? null,
        detail:
          criminalCount +
          ' criminal record(s) reported. HUD guidance requires an individualized assessment; this factor never rejects automatically.',
        adverseReason: {
          code: 'CRIMINAL_RECORD_INDIVIDUAL_REVIEW',
          label: 'Criminal history requires individualized assessment',
          detail: criminalCount + ' record(s) reported; no automatic adverse action is permitted.',
        },
      });
    }
  }

  if (criteria.incomeVerifiedBy) {
    if (employmentVerified === true) {
      factors.push({
        code: 'INCOME_VERIFICATION',
        label: 'Income verification',
        status: 'PASS',
        observed: true,
        threshold: criteria.incomeVerifiedBy,
        detail: 'The report shows income was verified as required.',
      });
    } else if (employmentVerified === false) {
      factors.push({
        code: 'INCOME_VERIFICATION',
        label: 'Income verification',
        status: 'REVIEW',
        observed: false,
        threshold: criteria.incomeVerifiedBy,
        detail:
          'The report shows income was not verified. The published criterion requires ' +
          criteria.incomeVerifiedBy +
          '.',
        adverseReason: {
          code: 'INCOME_NOT_VERIFIED',
          label: 'Income was not verified as required',
          detail: 'Published requirement: ' + criteria.incomeVerifiedBy + '.',
        },
      });
    } else {
      missingFacts.push('Income verification status was not present on the report.');
      factors.push({
        code: 'INCOME_VERIFICATION',
        label: 'Income verification',
        status: 'UNKNOWN',
        observed: null,
        threshold: criteria.incomeVerifiedBy,
        detail: 'The report did not state whether income was verified.',
      });
    }
  }

  const hasWrittenCriteria = Boolean(
    criteria.minCreditScore !== null && criteria.minCreditScore !== undefined ||
      criteria.maxRentToIncome !== null && criteria.maxRentToIncome !== undefined ||
      criteria.maxEvictions !== null && criteria.maxEvictions !== undefined ||
      criteria.criminalPolicy ||
      criteria.incomeVerifiedBy ||
      criteria.petPolicy ||
      criteria.occupancyStandard
  );

  const applicable = factors.filter((factor) => factor.status !== 'NOT_APPLICABLE');
  const anyFail = applicable.some((factor) => factor.status === 'FAIL');
  const anyUnknown = applicable.some((factor) => factor.status === 'UNKNOWN' || factor.status === 'REVIEW');

  let recommendation: ScreeningRecommendation;
  if (!hasWrittenCriteria) recommendation = 'NO_WRITTEN_CRITERIA';
  else if (applicable.length === 0) recommendation = 'INSUFFICIENT_DATA';
  else if (anyFail || anyUnknown) recommendation = 'MANUAL_REVIEW';
  else recommendation = 'MEETS_CRITERIA';

  const adverseReasons: ScreeningAdverseReason[] = [];
  const seen = new Set<string>();
  for (const factor of factors) {
    const reason = factor.adverseReason;
    if (reason && !seen.has(reason.code)) {
      seen.add(reason.code);
      adverseReasons.push(reason);
    }
  }

  return {
    version: SCREENING_EVALUATION_VERSION,
    evaluatedAt: new Date().toISOString(),
    criteria: {
      id: criteria.id,
      version: criteria.version,
      minCreditScore: criteria.minCreditScore ?? null,
      maxRentToIncome: criteria.maxRentToIncome ?? null,
      maxEvictions: criteria.maxEvictions ?? null,
      criminalPolicy: criteria.criminalPolicy ?? null,
      incomeVerifiedBy: criteria.incomeVerifiedBy ?? null,
    },
    rent: input.rent ?? null,
    monthlyIncome,
    criminalHistoryPresent,
    recommendation,
    factors,
    adverseReasons,
    missingFacts,
    note:
      'Advisory worksheet only. It compares reported facts with the written criteria and never changes application status. A human must make and document the decision.',
  };
}
