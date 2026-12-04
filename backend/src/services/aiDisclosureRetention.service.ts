import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { auditService } from './audit.service';

/**
 * Retention for the AI disclosure ledger.
 *
 * WHY THIS EXISTS
 * ---------------
 * `AIDisclosure` and `AIInteractionLog` are append-only: nothing in the
 * backend expires them, while the published guardrail policy promises a
 * bounded, configurable window (25 months by default). This service owns the
 * single deletion path, the dry-run used to preview it, and the audit row that
 * records each run.
 *
 * TWO RULES THAT MUST NOT BE "OPTIMISED" AWAY
 * -------------------------------------------
 *  1. Interactions are deleted before disclosures. `AIInteractionLog` carries
 *     a nullable FK to `AIDisclosure`; deleting the parent first would lean on
 *     the cascade, and an explicit child-first pass keeps the count honest.
 *  2. An unacknowledged disclosure that is *required* is live evidence of an
 *     obligation the platform created. While it is younger than 90 days it is
 *     exempt from retention, even when the configured window is shorter. The
 *     exemption is part of the DELETE predicate (an OR branch), never a
 *     post-filter: filtering after the fact would already have destroyed the
 *     row.
 */

/** Audit action written once per purge run. */
export const AI_DISCLOSURE_RETENTION_ACTION = 'AI_DISCLOSURE_RETENTION_PURGE';

/** 25 months — the floor promised by the guardrail policy. */
export const DEFAULT_AI_DISCLOSURE_RETENTION_DAYS = 760;

/** Anything shorter than this is treated as a misconfiguration. */
export const MIN_AI_DISCLOSURE_RETENTION_DAYS = 30;

/** Open acknowledgments are protected while this young, regardless of retention. */
export const OPEN_ACKNOWLEDGMENT_WINDOW_DAYS = 90;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Bulk system action, so there is no single entity id to point at. */
const RETENTION_ENTITY_ID = 'AI_DISCLOSURE_RETENTION';

let invalidRetentionDaysWarningLogged = false;

export interface PurgeExpiredDisclosuresOptions {
  /** Count rows without deleting them. */
  dryRun?: boolean;
  /** Clock override, primarily for tests and backfills. */
  now?: Date;
}

export interface PurgeExpiredDisclosuresResult {
  /** now - retentionDays: every row older than this is eligible. */
  cutoff: Date;
  interactionsDeleted: number;
  disclosuresDeleted: number;
  /** Disclosures exempt because their required acknowledgment is still open. */
  skippedForOpenAcknowledgment: number;
}

interface RetentionAuditDetails {
  cutoff: string;
  interactionsDeleted: number;
  disclosuresDeleted: number;
  skippedForOpenAcknowledgment: number;
  dryRun: boolean;
  retentionDays: number;
}

/**
 * Resolve the retention window from AI_DISCLOSURE_RETENTION_DAYS.
 *
 * Invalid input (non-numeric, non-finite, or below 30) falls back to 760 days.
 * A bad value is logged once per process, never thrown: importing or starting
 * the backend must not fail because an operator typo'd an env var.
 */
export function resolveRetentionDays(
  raw: string | undefined = process.env.AI_DISCLOSURE_RETENTION_DAYS
): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_AI_DISCLOSURE_RETENTION_DAYS;
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_AI_DISCLOSURE_RETENTION_DAYS) {
    if (!invalidRetentionDaysWarningLogged) {
      invalidRetentionDaysWarningLogged = true;
      console.warn(
        `[aiDisclosureRetention] Ignoring invalid AI_DISCLOSURE_RETENTION_DAYS=${JSON.stringify(
          raw
        )}; using the default of ${DEFAULT_AI_DISCLOSURE_RETENTION_DAYS} days.`
      );
    }
    return DEFAULT_AI_DISCLOSURE_RETENTION_DAYS;
  }

  return Math.floor(parsed);
}

/**
 * Delete (or count, for a dry run) ledger rows past the retention window.
 *
 * Idempotent: a second run over the same data deletes nothing and returns
 * zero counts, so it is safe to call from a scheduler.
 */
export async function purgeExpiredDisclosures(
  options: PurgeExpiredDisclosuresOptions = {}
): Promise<PurgeExpiredDisclosuresResult> {
  const dryRun = options.dryRun ?? false;
  const now = options.now ?? new Date();
  const retentionDays = resolveRetentionDays();

  const cutoff = new Date(now.getTime() - retentionDays * MS_PER_DAY);
  const openAcknowledgmentFloor = new Date(
    now.getTime() - OPEN_ACKNOWLEDGMENT_WINDOW_DAYS * MS_PER_DAY
  );

  /**
   * Deletable = past the retention cutoff AND not protected. The OR encodes:
   *   - acknowledgment was never required, OR
   *   - it was required and has been acknowledged, OR
   *   - it was required but the row is already older than 90 days.
   * The protected state is therefore createdAt >= 90 days ago with
   * acknowledgmentRequired = true and acknowledgedAt = null.
   */
  const deletableDisclosureWhere: Prisma.AIDisclosureWhereInput = {
    createdAt: { lt: cutoff },
    OR: [
      { acknowledgmentRequired: false },
      { acknowledgedAt: { not: null } },
      { createdAt: { lt: openAcknowledgmentFloor } },
    ],
  };

  const protectedOpenAcknowledgmentsWhere: Prisma.AIDisclosureWhereInput = {
    createdAt: { lt: cutoff, gte: openAcknowledgmentFloor },
    acknowledgmentRequired: true,
    acknowledgedAt: null,
  };

  const skippedForOpenAcknowledgment = await prisma.aIDisclosure.count({
    where: protectedOpenAcknowledgmentsWhere,
  });

  let interactionsDeleted: number;
  let disclosuresDeleted: number;

  if (dryRun) {
    interactionsDeleted = await prisma.aIInteractionLog.count({
      where: { createdAt: { lt: cutoff } },
    });
    disclosuresDeleted = await prisma.aIDisclosure.count({
      where: deletableDisclosureWhere,
    });
  } else {
    // Children first: AIInteractionLog.disclosureId references AIDisclosure.
    const interactions = await prisma.aIInteractionLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });
    interactionsDeleted = interactions.count;

    const disclosures = await prisma.aIDisclosure.deleteMany({
      where: deletableDisclosureWhere,
    });
    disclosuresDeleted = disclosures.count;

    console.log(
      `[aiDisclosureRetention] Purged ${disclosuresDeleted} disclosure(s) and ${interactionsDeleted} interaction(s) older than ${cutoff.toISOString()} (${retentionDays}d); skipped ${skippedForOpenAcknowledgment} open acknowledgment(s).`
    );
  }

  const result: PurgeExpiredDisclosuresResult = {
    cutoff,
    interactionsDeleted,
    disclosuresDeleted,
    skippedForOpenAcknowledgment,
  };

  await writeRetentionAuditEntry({
    cutoff: cutoff.toISOString(),
    interactionsDeleted,
    disclosuresDeleted,
    skippedForOpenAcknowledgment,
    dryRun,
    retentionDays,
  });

  if (dryRun) {
    console.log(
      `[aiDisclosureRetention] Dry run at ${cutoff.toISOString()} (${retentionDays}d): would delete ${disclosuresDeleted} disclosure(s) and ${interactionsDeleted} interaction(s); skipped ${skippedForOpenAcknowledgment} open acknowledgment(s).`
    );
  }

  return result;
}

/**
 * Write exactly one AuditEntry for the run.
 *
 * The real auditService exposes logComplianceAction; the reduced double in
 * src/__tests__/setup.ts does not, mirroring complianceScan.controller.ts's
 * appendAuditEntry. When that method exists it is the preferred writer; the
 * direct Prisma insert is the fallback and carries the structured fields
 * (actionType / severity) that make the retention run queryable.
 */
async function writeRetentionAuditEntry(details: RetentionAuditDetails): Promise<void> {
  const writer = (auditService as { logComplianceAction?: (...args: any[]) => any })
    .logComplianceAction;

  if (typeof writer === 'function') {
    try {
      // A purge is a system action, not a request; give the audit service the
      // request-shaped context it reads without inventing a user.
      const systemRequest = {
        user: undefined,
        ip: undefined,
        socket: {},
        headers: {},
      };

      await writer.call(
        auditService,
        systemRequest,
        AI_DISCLOSURE_RETENTION_ACTION,
        'AIDisclosure',
        RETENTION_ENTITY_ID,
        'AI_DISCLOSURE',
        details,
        // A sweep is routine, not an incident: keep it out of the WARNING
        // stream and tag it so retention runs are queryable by actionType.
        { severity: 'INFO', actionType: 'RETENTION' }
      );
      return;
    } catch (error) {
      console.error(
        '[aiDisclosureRetention] auditService.logComplianceAction failed; writing AuditEntry directly:',
        error
      );
    }
  }

  await prisma.auditEntry.create({
    data: {
      action: AI_DISCLOSURE_RETENTION_ACTION,
      actionType: 'RETENTION',
      entityType: 'AIDisclosure',
      entityId: RETENTION_ENTITY_ID,
      complianceType: 'AI_DISCLOSURE',
      severity: 'INFO',
      details: details as unknown as Prisma.InputJsonValue,
    },
  });
}

export default purgeExpiredDisclosures;
