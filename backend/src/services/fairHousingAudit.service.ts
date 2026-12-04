import { prisma } from '../config/database';

export class FairHousingAuditService {
  /**
   * Append an immutable fair-housing audit entry.
   * These records are never updated or deleted.
   */
  async record(data: {
    applicationId?: string;
    rentalId: string;
    actorId?: string;
    action: string;
    criteriaId?: string;
    decisionId?: string;
    metadata?: any;
  }) {
    const entry = await prisma.fairHousingAudit.create({
      data: {
        applicationId: data.applicationId,
        rentalId: data.rentalId,
        actorId: data.actorId,
        action: data.action,
        criteriaId: data.criteriaId,
        decisionId: data.decisionId,
        metadata: data.metadata,
        occurredAt: new Date(),
      },
      include: {
        Actor: { select: { id: true, email: true } },
        Criteria: { select: { id: true, version: true } },
        Decision: { select: { id: true, decision: true } },
      },
    });

    return entry;
  }

  /**
   * Get the audit trail for a rental within a date range.
   * Ordered by occurredAt descending (newest first).
   */
  async getAuditTrail(rentalId: string, from?: Date, to?: Date) {
    const where: any = { rentalId };
    if (from || to) {
      where.occurredAt = {};
      if (from) where.occurredAt.gte = from;
      if (to) where.occurredAt.lte = to;
    }

    return prisma.fairHousingAudit.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
      include: {
        Actor: { select: { id: true, email: true } },
        Criteria: { select: { id: true, version: true } },
        Decision: { select: { id: true, decision: true, rationale: true } },
        Application: { select: { id: true } },
      },
    });
  }

  /**
   * Get audit entries for a specific application.
   */
  async getApplicationAuditTrail(applicationId: string) {
    return prisma.fairHousingAudit.findMany({
      where: { applicationId },
      orderBy: { occurredAt: 'desc' },
      include: {
        Actor: { select: { id: true, email: true } },
        Criteria: { select: { id: true, version: true } },
        Decision: { select: { id: true, decision: true } },
      },
    });
  }
}

export const fairHousingAuditService = new FairHousingAuditService();