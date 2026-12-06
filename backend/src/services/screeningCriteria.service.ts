import { prisma } from '../config/database';
import { fairHousingAuditService } from './fairHousingAudit.service';

/**
 * A criteria lifecycle failure with the HTTP status the controller should
 * surface. Criteria are the standard applicants are judged against, so a
 * missing/self-approved/unapproved version is a client error with a specific
 * reason, never a generic 500.
 */
export class ScreeningCriteriaError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ScreeningCriteriaError';
    this.statusCode = statusCode;
  }
}

const APPROVER_INCLUDE = {
  WrittenBy: { select: { id: true, email: true, firstName: true, lastName: true } },
  ApprovedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
} as const;

export class ScreeningCriteriaService {
  /**
   * A new version is always inactive and unapproved. Activation is a separate
   * act performed by a second operator, so no request can publish a standard
   * that only its author has seen.
   */
  async createCriteria(data: {
    rentalId: string;
    version: number;
    minCreditScore?: number;
    maxRentToIncome?: number;
    maxEvictions?: number;
    criminalPolicy?: string;
    incomeVerifiedBy?: string;
    petPolicy?: string;
    occupancyStandard?: string;
    writtenById: string;
    effectiveFrom?: Date;
  }) {
    return prisma.screeningCriteria.create({
      data: {
        rentalId: data.rentalId,
        version: data.version,
        isActive: false,
        minCreditScore: data.minCreditScore,
        maxRentToIncome: data.maxRentToIncome,
        maxEvictions: data.maxEvictions,
        criminalPolicy: data.criminalPolicy,
        incomeVerifiedBy: data.incomeVerifiedBy,
        petPolicy: data.petPolicy,
        occupancyStandard: data.occupancyStandard,
        writtenById: data.writtenById,
        effectiveFrom: data.effectiveFrom,
      },
      include: APPROVER_INCLUDE,
    });
  }

  async listCriteria(rentalId: string) {
    return prisma.screeningCriteria.findMany({
      where: { rentalId },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
      include: {
        WrittenBy: { select: { id: true, email: true } },
        ApprovedBy: { select: { id: true, email: true } },
        _count: { select: { ScreeningReports: true } },
      },
    });
  }

  async getActiveCriteria(rentalId: string) {
    return prisma.screeningCriteria.findFirst({
      where: { rentalId, isActive: true },
      include: {
        WrittenBy: { select: { id: true, email: true } },
        ApprovedBy: { select: { id: true, email: true } },
      },
    });
  }

  /**
   * Record that a second operator read and approved this version. Approval is
   * attributed to the session; the author cannot approve their own worksheet.
   */
  async approveCriteria(id: string, rentalId: string, approvedById: string) {
    const target = await prisma.screeningCriteria.findUnique({ where: { id } });
    if (!target || target.rentalId !== rentalId) {
      throw new ScreeningCriteriaError(404, 'Screening criteria not found for this rental');
    }
    if (target.approvedById || target.approvedAt) {
      throw new ScreeningCriteriaError(409, 'This screening criteria version has already been approved.');
    }
    if (target.writtenById === approvedById) {
      throw new ScreeningCriteriaError(
        403,
        'A screening criteria version must be approved by a different operator than its author.'
      );
    }

    const approvedAt = new Date();
    const approved = await prisma.screeningCriteria.update({
      where: { id },
      data: { approvedById, approvedAt },
      include: APPROVER_INCLUDE,
    });

    // Governance evidence is best-effort: a failed audit write must not undo an
    // approval, but the approval timestamp remains on the row either way.
    try {
      await prisma.auditEntry.create({
        data: {
          action: 'CRITERIA_APPROVED',
          actionType: 'CRITERIA_GOVERNANCE',
          correlationId: id,
          entityType: 'ScreeningCriteria',
          entityId: id,
          entitySubType: 'ScreeningCriteria',
          complianceType: 'FAIR_HOUSING',
          severity: 'INFO',
          userId: approvedById,
          ipAddress: '',
          userAgent: '',
          details: {
            rentalId,
            version: target.version,
            writtenById: target.writtenById,
            approvedById,
            approvedAt: approvedAt.toISOString(),
          },
        },
      });
    } catch (error) {
      console.error('Failed to record CRITERIA_APPROVED audit entry for criteria ' + id, error);
    }
    try {
      await fairHousingAuditService.record({
        rentalId,
        actorId: approvedById,
        action: 'CRITERIA_APPROVED',
        criteriaId: id,
        metadata: {
          version: target.version,
          writtenById: target.writtenById,
          approvedById,
        },
      });
    } catch (error) {
      console.error('Failed to record CRITERIA_APPROVED fair-housing audit for criteria ' + id, error);
    }

    return approved;
  }

  /**
   * Make an approved version the one new applications are judged against.
   * Refuses unapproved and self-approved versions even if a row reached that
   * state by a direct database write.
   */
  async activateCriteria(id: string, rentalId: string, actorId?: string) {
    const target = await prisma.screeningCriteria.findUnique({ where: { id } });
    if (!target || target.rentalId !== rentalId) {
      throw new ScreeningCriteriaError(404, 'Screening criteria not found for this rental');
    }
    if (!target.approvedById || !target.approvedAt) {
      throw new ScreeningCriteriaError(
        409,
        'This screening criteria version has not been approved by a second operator.'
      );
    }
    if (target.approvedById === target.writtenById) {
      throw new ScreeningCriteriaError(
        409,
        'This screening criteria version was self-approved and cannot be activated.'
      );
    }

    const activated = await prisma.$transaction(async (tx) => {
      await tx.screeningCriteria.updateMany({
        where: { rentalId, isActive: true },
        data: { isActive: false },
      });
      return tx.screeningCriteria.update({
        where: { id },
        data: { isActive: true },
        include: APPROVER_INCLUDE,
      });
    });

    try {
      await prisma.auditEntry.create({
        data: {
          action: 'CRITERIA_ACTIVATED',
          actionType: 'CRITERIA_GOVERNANCE',
          correlationId: id,
          entityType: 'ScreeningCriteria',
          entityId: id,
          entitySubType: 'ScreeningCriteria',
          complianceType: 'FAIR_HOUSING',
          severity: 'INFO',
          userId: actorId,
          ipAddress: '',
          userAgent: '',
          details: {
            rentalId,
            version: target.version,
            writtenById: target.writtenById,
            approvedById: target.approvedById,
            approvedAt: target.approvedAt.toISOString(),
          },
        },
      });
    } catch (error) {
      console.error('Failed to record CRITERIA_ACTIVATED audit entry for criteria ' + id, error);
    }
    try {
      await fairHousingAuditService.record({
        rentalId,
        actorId,
        action: 'CRITERIA_ACTIVATED',
        criteriaId: id,
        metadata: {
          version: target.version,
          writtenById: target.writtenById,
          approvedById: target.approvedById,
        },
      });
    } catch (error) {
      console.error('Failed to record CRITERIA_ACTIVATED fair-housing audit for criteria ' + id, error);
    }

    return activated;
  }
}

export const screeningCriteriaService = new ScreeningCriteriaService();
