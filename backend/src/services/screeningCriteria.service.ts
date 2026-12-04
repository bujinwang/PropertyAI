import { prisma } from '../config/database';

export class ScreeningCriteriaService {
  async createCriteria(data: {
    rentalId: string;
    version: number;
    isActive?: boolean;
    minCreditScore?: number;
    maxRentToIncome?: number;
    maxEvictions?: number;
    criminalPolicy?: string;
    incomeVerifiedBy?: string;
    petPolicy?: string;
    occupancyStandard?: string;
    writtenById: string;
    approvedById?: string;
    effectiveFrom?: Date;
  }) {
    if (data.isActive) {
      await prisma.screeningCriteria.updateMany({
        where: { rentalId: data.rentalId, isActive: true },
        data: { isActive: false },
      });
    }

    return prisma.screeningCriteria.create({
      data: {
        rentalId: data.rentalId,
        version: data.version,
        isActive: data.isActive ?? false,
        minCreditScore: data.minCreditScore,
        maxRentToIncome: data.maxRentToIncome,
        maxEvictions: data.maxEvictions,
        criminalPolicy: data.criminalPolicy,
        incomeVerifiedBy: data.incomeVerifiedBy,
        petPolicy: data.petPolicy,
        occupancyStandard: data.occupancyStandard,
        writtenById: data.writtenById,
        approvedById: data.approvedById,
        effectiveFrom: data.effectiveFrom,
      },
      include: {
        WrittenBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        ApprovedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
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

  async activateCriteria(id: string, rentalId: string) {
    const target = await prisma.screeningCriteria.findUnique({ where: { id } });
    if (!target || target.rentalId !== rentalId) {
      throw new Error('Criteria not found for this rental');
    }

    await prisma.screeningCriteria.updateMany({
      where: { rentalId, isActive: true },
      data: { isActive: false },
    });

    return prisma.screeningCriteria.update({
      where: { id },
      data: { isActive: true },
      include: {
        WrittenBy: { select: { id: true, email: true } },
        ApprovedBy: { select: { id: true, email: true } },
      },
    });
  }

  async approveCriteria(id: string, approvedById: string) {
    return prisma.screeningCriteria.update({
      where: { id },
      data: { approvedById },
      include: {
        WrittenBy: { select: { id: true, email: true } },
        ApprovedBy: { select: { id: true, email: true } },
      },
    });
  }
}

export const screeningCriteriaService = new ScreeningCriteriaService();
