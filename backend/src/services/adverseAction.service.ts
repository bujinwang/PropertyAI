import { prisma } from '../config/database';
import { AdverseActionStage } from '@prisma/client';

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
  }) {
    const disputeWindowDays = data.disputeWindowDays ?? 5;
    const disputeDeadlineAt = new Date(Date.now() + disputeWindowDays * 24 * 60 * 60 * 1000);

    const notice = await prisma.adverseActionNotice.create({
      data: {
        applicationId: data.applicationId,
        rentalId: data.rentalId,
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
        occurredAt: new Date(),
      },
      include: {
        Application: { select: { id: true, applicantId: true, rentalId: true } },
        Rental: { select: { id: true, title: true } },
        ScreeningReport: { select: { id: true, provider: true } },
      },
    });

    await prisma.auditEntry.create({
      data: {
        action: 'PRE_ADVERSE_NOTICE_CREATED',
        entityType: 'AdverseActionNotice',
        entityId: notice.id,
        complianceType: 'FCRA',
        severity: 'INFO',
        ipAddress: '',
        userAgent: '',
        details: { applicationId: data.applicationId },
      },
    });

    return notice;
  }

  /**
   * Advance to final adverse action notice after dispute window.
   * FCRA §615(a) requires: CRA contact info, statement that CRA did not decide,
   * right to free copy, right to dispute.
   */
  async advanceToAdverseNotice(id: string) {
    const notice = await prisma.adverseActionNotice.findUnique({ where: { id } });
    if (!notice) {
      throw new Error('Notice not found');
    }
    if (notice.stage !== AdverseActionStage.PRE_ADVERSE) {
      throw new Error('Can only advance from PRE_ADVERSE stage');
    }
    if (!notice.craName || !notice.craAddress || !notice.craPhone ||
        !notice.freeCopyRightsUrl || !notice.disputeRightsUrl) {
      throw new Error('Missing required FCRA §615(a) fields for adverse notice');
    }

    return prisma.adverseActionNotice.update({
      where: { id },
      data: { stage: AdverseActionStage.ADVERSE },
      include: {
        Application: true,
        Rental: true,
        ScreeningReport: true,
      },
    });
  }

  /**
   * Rescind an adverse action notice (audit trail preserved).
   */
  async rescindNotice(id: string) {
    return prisma.adverseActionNotice.update({
      where: { id },
      data: { stage: AdverseActionStage.RESCINDED },
    });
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