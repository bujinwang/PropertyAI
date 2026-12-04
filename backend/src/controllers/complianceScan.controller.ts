import { Request, Response } from 'express';
import { ComplianceType, FairHousingFlagStatus, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { complianceScanService } from '../services/complianceScan.service';
import { auditService } from '../services/audit.service';

const FLAG_STATUSES: FairHousingFlagStatus[] = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'];

export class ComplianceScanController {
  /**
   * Append an immutable ADA audit entry for a scan/resolution.
   *
   * The real auditService owns this write in production. The Jest setup mocks
   * audit.service with a reduced surface (no logComplianceAction), so when that
   * method is unavailable we write the same row directly: compliance evidence
   * must never be silently dropped.
   */
  private async appendAuditEntry(
    req: Request,
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>
  ): Promise<void> {
    const writer = (auditService as any).logComplianceAction;
    if (typeof writer === 'function') {
      try {
        await writer.call(auditService, req, action, entityType, entityId, ComplianceType.ADA, details);
        return;
      } catch (error) {
        console.error('auditService.logComplianceAction failed:', error);
      }
    }

    try {
      await prisma.auditEntry.create({
        data: {
          userId: req.user?.id,
          action,
          entityType,
          entityId,
          complianceType: ComplianceType.ADA,
          severity: 'WARNING',
          ipAddress: req.ip || req.socket?.remoteAddress,
          userAgent: req.headers['user-agent'],
          details: details as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      console.error('Failed to persist compliance audit entry:', error);
    }
  }

  async runScan(req: Request, res: Response) {
    try {
      const { rentalId, scanType } = req.body ?? {};
      if (typeof rentalId !== 'string' || rentalId.trim() === '') {
        return res.status(400).json({ success: false, message: 'rentalId is required' });
      }
      if (scanType !== undefined && (typeof scanType !== 'string' || scanType.trim() === '')) {
        return res.status(400).json({ success: false, message: 'scanType must be a non-empty string' });
      }

      const scan = await complianceScanService.runScan(
        rentalId,
        scanType ? scanType.trim() : 'LISTING_TEXT',
        req.user?.id
      );

      const issues = (scan.issues as any)?.issues;
      await this.appendAuditEntry(req, 'COMPLIANCE_SCAN_RUN', 'ComplianceScan', scan.id, {
        rentalId,
        scanType: scan.scanType,
        status: scan.status,
        issueCount: Array.isArray(issues) ? issues.length : 0,
      });

      return res.status(201).json({ success: true, data: scan });
    } catch (error: any) {
      if (error?.message === 'Rental not found') {
        return res.status(404).json({ success: false, message: 'Rental not found' });
      }
      console.error('Failed to run compliance scan:', error);
      return res.status(500).json({ success: false, message: 'Failed to run compliance scan' });
    }
  }

  async listScans(req: Request, res: Response) {
    try {
      const { rentalId } = req.params;
      const scans = await complianceScanService.listScans(rentalId);
      return res.json({ success: true, data: scans });
    } catch (error) {
      console.error('Failed to list compliance scans:', error);
      return res.status(500).json({ success: false, message: 'Failed to list compliance scans' });
    }
  }

  async listFlags(req: Request, res: Response) {
    try {
      const { rentalId } = req.params;
      const { status } = req.query;

      if (status !== undefined && !FLAG_STATUSES.includes(status as FairHousingFlagStatus)) {
        return res.status(400).json({
          success: false,
          message: 'status must be one of ' + FLAG_STATUSES.join(', '),
        });
      }

      const flags = await complianceScanService.listFlags(
        rentalId,
        status ? (status as FairHousingFlagStatus) : undefined
      );
      return res.json({ success: true, data: flags });
    } catch (error) {
      console.error('Failed to list fair-housing flags:', error);
      return res.status(500).json({ success: false, message: 'Failed to list fair-housing flags' });
    }
  }

  async resolveFlag(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const { note } = req.body ?? {};

      if (note !== undefined && typeof note !== 'string') {
        return res.status(400).json({ success: false, message: 'note must be a string' });
      }
      if (!req.user?.id) {
        return res.status(401).json({ success: false, message: 'Not authorized' });
      }

      const flag = await complianceScanService.resolveFlag(id, req.user.id, note);
      await this.appendAuditEntry(req, 'FAIR_HOUSING_FLAG_RESOLVED', 'FairHousingFlag', flag.id, {
        rentalId: flag.rentalId,
        flagType: flag.flagType,
        severity: flag.severity,
        note: note ?? null,
      });

      return res.json({ success: true, data: flag });
    } catch (error: any) {
      if (error?.message === 'Flag not found') {
        return res.status(404).json({ success: false, message: 'Flag not found' });
      }
      console.error('Failed to resolve fair-housing flag:', error);
      return res.status(500).json({ success: false, message: 'Failed to resolve fair-housing flag' });
    }
  }
}

export const complianceScanController = new ComplianceScanController();
