import { prisma } from '../config/database';
import { AdverseActionStage } from '@prisma/client';
import { fairHousingAuditService } from './fairHousingAudit.service';

/**
 * Error carrying the HTTP status the controller should surface. Adverse-action
 * sequencing failures are client errors (404 missing notice, 400 wrong stage,
 * 409 open dispute window), not generic 500s.
 */
export class AdverseActionError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AdverseActionError';
    this.statusCode = statusCode;
  }
}

/** Serialise an optional Date for a Json column (Prisma stores it as text). */
function isoOrNull(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export class AdverseActionService {
  /**
   * Create a pre-adverse action notice (FCRA §615(a)).
   * Must include: report copy URL, summary of rights URL.
   */
  async createPreAdverseNotice(data: {
    applicationId: string;
    rentalId: string;
    screeningReportId: string;
    craName: string;
    craAddress: string;
    craPhone: string;
    freeCopyRightsUrl: string;
    disputeRightsUrl: string;
    reportCopyUrl: string;
    summaryOfRightsUrl: string;
    disputeWindowDays?: number;
    actorId?: string;
  }) {
    const report = await prisma.screeningReport.findUnique({
      where: { id: data.screeningReportId },
      select: {
        id: true,
        applicationId: true,
        DecisionRecord: {
          select: {
            decision: true,
            reasonCodes: true,
            decidedById: true,
            reviewedById: true,
            reviewedAt: true,
          },
        },
        Application: { select: { id: true, rentalId: true } },
      },
    });
    if (!report) {
      throw new AdverseActionError(404, 'Screening report not found');
    }
    if (report.Application.id !== data.applicationId) {
      throw new AdverseActionError(409, 'The screening report does not belong to this application');
    }
    if (data.rentalId !== report.Application.rentalId) {
      throw new AdverseActionError(409, 'The rental does not match the application');
    }
    // FCRA sequencing is not a UI convention: a pre-adverse notice is the first
    // step of an adverse action, so a recorded REJECTED decision must exist. The
    // old route let an operator send the notice with no decision at all.
    if (!report.DecisionRecord || report.DecisionRecord.decision !== 'REJECTED') {
      throw new AdverseActionError(
        409,
        'A pre-adverse notice requires a recorded REJECTED screening decision for this report.'
      );
    }
    // Separation of duties: the person who denied the applicant cannot be the
    // only person who signs off on the denial. A notice is the moment the
    // decision leaves the building, so it requires an independent reviewer.
    if (!report.DecisionRecord.reviewedById || !report.DecisionRecord.reviewedAt) {
      throw new AdverseActionError(
        409,
        'A denial must be reviewed by a second operator before an adverse-action notice can be issued.'
      );
    }
    if (report.DecisionRecord.reviewedById === report.DecisionRecord.decidedById) {
      throw new AdverseActionError(
        409,
        'The denial was self-reviewed and cannot be used to issue an adverse-action notice.'
      );
    }

    const disputeWindowDays = data.disputeWindowDays ?? 5;
    // A zero or negative window would create a notice whose dispute period is
    // already closed when it is issued, defeating the §615(a) opportunity to
    // dispute. Keep the range short and explicit; default remains five days.
    if (
      typeof disputeWindowDays !== 'number' ||
      !Number.isInteger(disputeWindowDays) ||
      disputeWindowDays < 1 ||
      disputeWindowDays > 30
    ) {
      throw new AdverseActionError(400, 'disputeWindowDays must be an integer between 1 and 30');
    }
    const disputeDeadlineAt = new Date(Date.now() + disputeWindowDays * 24 * 60 * 60 * 1000);

    const notice = await prisma.adverseActionNotice.create({
      data: {
        applicationId: data.applicationId,
        rentalId: report.Application.rentalId,
        screeningReportId: data.screeningReportId,
        stage: AdverseActionStage.PRE_ADVERSE,
        disputeDeadlineAt,
        craName: data.craName,
        craAddress: data.craAddress,
        craPhone: data.craPhone,
        freeCopyRightsUrl: data.freeCopyRightsUrl,
        disputeRightsUrl: data.disputeRightsUrl,
        reportCopyUrl: data.reportCopyUrl,
        summaryOfRightsUrl: data.summaryOfRightsUrl,
        reasonCodes: report.DecisionRecord.reasonCodes,
        occurredAt: new Date(),
      },
      include: {
        Application: { select: { id: true, applicantId: true, rentalId: true } },
        Rental: { select: { id: true, title: true } },
        ScreeningReport: { select: { id: true, provider: true } },
      },
    });

    // The notice is the deliverable. A failed audit write must not produce a
    // 500 that makes the operator send the same notice twice.
    try {
      await prisma.auditEntry.create({
        data: {
          action: 'PRE_ADVERSE_NOTICE_CREATED',
          actionType: 'ADVERSE_ACTION',
          entityType: 'AdverseActionNotice',
          entityId: notice.id,
          correlationId: data.screeningReportId,
          complianceType: 'FCRA',
          severity: 'INFO',
          userId: data.actorId,
          ipAddress: '',
          userAgent: '',
          details: {
            applicationId: data.applicationId,
            reviewedById: report.DecisionRecord.reviewedById,
            reasonCodes: notice.reasonCodes,
            disputeDeadlineAt: notice.disputeDeadlineAt?.toISOString() ?? null,
          },
        },
      });
    } catch (error) {
      console.error('Failed to record PRE_ADVERSE_NOTICE_CREATED audit for notice ' + notice.id, error);
    }

    return notice;
  }

  /**
   * Advance to final adverse action notice after the dispute window.
   *
   * FCRA §615(a) requires the applicant get a meaningful chance to dispute the
   * report before the final action: the notice may only advance once
   * `disputeDeadlineAt` has passed. It also requires: CRA contact info, a
   * statement that the CRA did not decide, the right to a free copy, and the
   * right to dispute.
   *
   * History is append-only: `occurredAt` is left untouched and the stage
   * transition is recorded as an AuditEntry plus a FairHousingAudit row.
   */
  async advanceToAdverseNotice(id: string, actorId?: string) {
    const notice = await prisma.adverseActionNotice.findUnique({
      where: { id },
      include: {
        Application: { select: { id: true, applicantId: true, rentalId: true } },
        ScreeningReport: { select: { id: true, provider: true } },
      },
    });
    if (!notice) {
      throw new AdverseActionError(404, 'Notice not found');
    }
    if (notice.stage !== AdverseActionStage.PRE_ADVERSE) {
      throw new AdverseActionError(400, 'Can only advance from PRE_ADVERSE stage');
    }
    if (notice.disputeDeadlineAt && notice.disputeDeadlineAt.getTime() > Date.now()) {
      throw new AdverseActionError(409, 'The dispute window has not closed yet');
    }
    if (!notice.craName || !notice.craAddress || !notice.craPhone ||
        !notice.freeCopyRightsUrl || !notice.disputeRightsUrl) {
      throw new AdverseActionError(400, 'Missing required FCRA §615(a) fields for adverse notice');
    }

    const updated = await prisma.adverseActionNotice.update({
      where: { id },
      data: { stage: AdverseActionStage.ADVERSE },
      include: {
        Application: true,
        Rental: true,
        ScreeningReport: true,
      },
    });

    const rentalId = notice.rentalId ?? notice.Application?.rentalId;

    // Evidence trail: never let an audit write undo the state change that
    // already happened. Missing evidence is logged, the transition stands.
    try {
      await prisma.auditEntry.create({
        data: {
          userId: actorId,
          action: 'ADVERSE_ACTION_ISSUED',
          actionType: 'ADVERSE_ACTION',
          entityType: 'AdverseActionNotice',
          entityId: notice.id,
          correlationId: notice.screeningReportId ?? notice.id,
          complianceType: 'FCRA',
          severity: 'WARNING',
          ipAddress: '',
          userAgent: '',
          details: {
            stage: AdverseActionStage.ADVERSE,
            disputeDeadlineAt: isoOrNull(notice.disputeDeadlineAt),
          },
        },
      });
    } catch (error) {
      console.error('Failed to record ADVERSE_ACTION audit entry for notice ' + notice.id, error);
    }

    try {
      if (rentalId) {
        await fairHousingAuditService.record({
          applicationId: notice.applicationId ?? notice.Application?.id ?? undefined,
          rentalId,
          actorId,
          action: 'ADVERSE_ACTION_ISSUED',
          metadata: {
            noticeId: notice.id,
            stage: AdverseActionStage.ADVERSE,
            disputeDeadlineAt: isoOrNull(notice.disputeDeadlineAt),
          },
        });
      }
    } catch (error) {
      console.error('Failed to record ADVERSE_ACTION_ISSUED fair-housing audit for notice ' + notice.id, error);
    }

    return updated;
  }

  /**
   * Rescind an adverse action notice (audit trail preserved).
   *
   * Allowed from PRE_ADVERSE (the applicant was never finally denied) and
   * ADVERSE (the decision is reversed). A rescinded notice is terminal, so a
   * second rescind is a client error rather than a silent no-op.
   */
  async rescindNotice(id: string, reason?: string, actorId?: string) {
    const notice = await prisma.adverseActionNotice.findUnique({
      where: { id },
      include: {
        Application: { select: { id: true, applicantId: true, rentalId: true } },
      },
    });
    if (!notice) {
      throw new AdverseActionError(404, 'Notice not found');
    }
    if (notice.stage === AdverseActionStage.RESCINDED) {
      throw new AdverseActionError(400, 'Notice has already been rescinded');
    }
    if (notice.stage !== AdverseActionStage.PRE_ADVERSE && notice.stage !== AdverseActionStage.ADVERSE) {
      throw new AdverseActionError(400, 'Only PRE_ADVERSE or ADVERSE notices can be rescinded');
    }

    const updated = await prisma.adverseActionNotice.update({
      where: { id },
      data: { stage: AdverseActionStage.RESCINDED },
    });

    const rentalId = notice.rentalId ?? notice.Application?.rentalId;
    const trimmedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : undefined;

    try {
      await prisma.auditEntry.create({
        data: {
          userId: actorId,
          action: 'ADVERSE_ACTION_RESCINDED',
          actionType: 'ADVERSE_ACTION_RESCIND',
          entityType: 'AdverseActionNotice',
          entityId: notice.id,
          correlationId: notice.screeningReportId ?? notice.id,
          complianceType: 'FCRA',
          severity: 'WARNING',
          ipAddress: '',
          userAgent: '',
          details: {
            stage: AdverseActionStage.RESCINDED,
            disputeDeadlineAt: isoOrNull(notice.disputeDeadlineAt),
            ...(trimmedReason ? { reason: trimmedReason } : {}),
          },
        },
      });
    } catch (error) {
      console.error('Failed to record ADVERSE_ACTION_RESCIND audit entry for notice ' + notice.id, error);
    }

    try {
      if (rentalId) {
        await fairHousingAuditService.record({
          applicationId: notice.applicationId ?? notice.Application?.id ?? undefined,
          rentalId,
          actorId,
          action: 'ADVERSE_ACTION_RESCINDED',
          metadata: {
            noticeId: notice.id,
            stage: AdverseActionStage.RESCINDED,
            disputeDeadlineAt: isoOrNull(notice.disputeDeadlineAt),
            ...(trimmedReason ? { reason: trimmedReason } : {}),
          },
        });
      }
    } catch (error) {
      console.error('Failed to record ADVERSE_ACTION_RESCINDED fair-housing audit for notice ' + notice.id, error);
    }

    return updated;
  }

  /**
   * Get all adverse action notices for an application.
   */
  async getNoticesForApplication(applicationId: string) {
    return prisma.adverseActionNotice.findMany({
      where: { applicationId },
      orderBy: { occurredAt: 'desc' },
      include: {
        ScreeningReport: { select: { id: true, provider: true } },
        Rental: { select: { id: true, title: true } },
      },
    });
  }
}

export const adverseActionService = new AdverseActionService();
