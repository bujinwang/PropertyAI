import { AuditSeverity, ComplianceType } from '@prisma/client';
import { Request } from 'express';
import { prisma } from '../config/database';

/**
 * Error carrying the HTTP status the API layer should surface. The audit trail
 * is append-only, so correction failures are client errors (missing target,
 * missing reason) rather than generic 500s.
 */
export class AuditServiceError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'AuditServiceError';
    this.statusCode = statusCode;
  }
}

export interface AuditLogData {
  userId?: string;
  action: string;
  entityType: string;
  entityId: string;
  details?: any;
  complianceType?: ComplianceType;
  severity?: AuditSeverity;
  /**
   * Structured taxonomy fields added for the Phase 1 compliance surface.
   * They let a caller say what kind of event this is, which multi-step chain it
   * belongs to, and which sub-record it concerns, instead of folding all three
   * into free-text `details`.
   */
  actionType?: string;
  correlationId?: string;
  entitySubType?: string;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
}

/**
 * Loose shape accepted by {@link AuditService.logEvent} for object-style calls.
 * These calls use the pre-migration field names (resourceType / resourceId /
 * riskLevel) which are normalised onto {@link AuditLogData} before persisting.
 */
export interface AuditEventData {
  userId?: string | null;
  action: string;
  resourceType?: string;
  resourceId?: string;
  details?: any;
  riskLevel?: string;
  // Direct AuditLogData-style fields are also accepted for convenience.
  entityType?: string;
  entityId?: string;
  severity?: AuditSeverity;
  complianceType?: ComplianceType;
  ipAddress?: string;
  userAgent?: string;
  sessionId?: string;
}

/**
 * Normalise a risk level onto the Prisma {@link AuditSeverity} enum.
 * Accepts lowercase (`low`/`medium`/`high`/`critical`) and already-uppercase
 * enum values (`INFO`/`WARNING`/`ERROR`/`CRITICAL`).
 */
function normalizeSeverity(value?: string | null): AuditSeverity | undefined {
  if (!value) return undefined;
  const upper = value.toUpperCase();
  if (upper === 'LOW') return 'INFO';
  if (upper === 'MEDIUM') return 'WARNING';
  if (upper === 'HIGH') return 'ERROR';
  if (upper === 'CRITICAL') return 'CRITICAL';
  if (upper === 'INFO' || upper === 'WARNING' || upper === 'ERROR') {
    return upper as AuditSeverity;
  }
  return undefined;
}

export class AuditService {
  /**
   * Create an audit log entry
   */
  async createAuditLog(data: AuditLogData) {
    try {
      const auditEntry = await prisma.auditEntry.create({
        data: {
          userId: data.userId,
          action: data.action,
          entityType: data.entityType,
          entityId: data.entityId,
          details: data.details || {},
          complianceType: data.complianceType,
          severity: data.severity || 'INFO',
          actionType: data.actionType,
          correlationId: data.correlationId,
          entitySubType: data.entitySubType,
          ipAddress: data.ipAddress,
          userAgent: data.userAgent,
          sessionId: data.sessionId,
          timestamp: new Date(),
        },
      });

      return auditEntry;
    } catch (error) {
      console.error('Error creating audit log:', error);
      throw error;
    }
  }

  /**
   * Log an audit event.
   *
   * Supports the two call shapes used across the codebase:
   *  1. Positional: `logEvent(action, entityId, details?)`
   *  2. Object:     `logEvent({ userId, action, resourceType, resourceId, details, riskLevel })`
   *
   * Object-shape calls are normalised onto {@link AuditLogData}
   * (resourceType → entityType, resourceId → entityId, riskLevel → severity).
   * When no entity type is supplied it defaults to `'SYSTEM'`.
   *
   * These two overload signatures are intentional and are what keeps
   * `entityId` required for the positional form. ESLint's base
   * `no-dupe-class-members` cannot tell TypeScript overload signatures apart
   * from a genuine duplicate method, so `backend/.eslintrc.js` disables the
   * base rule and enables `@typescript-eslint/no-dupe-class-members`, which
   * understands them. Do not delete these signatures to satisfy the linter.
   */
  async logEvent(action: string, entityId: string, details?: any): Promise<any>;
  async logEvent(data: AuditEventData): Promise<any>;
  async logEvent(
    actionOrData: string | AuditEventData,
    entityId?: string,
    details?: any
  ): Promise<any> {
    // Shape 1 — positional: logEvent(action, entityId, details?)
    if (typeof actionOrData === 'string') {
      return this.createAuditLog({
        action: actionOrData,
        entityType: 'SYSTEM',
        entityId: entityId ?? '',
        details,
      });
    }

    // Shape 2 — object: normalise the pre-migration field names.
    const data = actionOrData;
    return this.createAuditLog({
      userId: data.userId ?? undefined,
      action: data.action,
      entityType: data.entityType ?? data.resourceType ?? 'SYSTEM',
      entityId: data.entityId ?? data.resourceId ?? '',
      details: data.details,
      complianceType: data.complianceType,
      severity: normalizeSeverity(data.riskLevel) ?? data.severity,
      ipAddress: data.ipAddress,
      userAgent: data.userAgent,
      sessionId: data.sessionId,
    });
  }

  /**
   * Log user action with request context
   */
  async logUserAction(
    req: Request,
    action: string,
    entityType: string,
    entityId: string,
    details?: any,
    severity: AuditSeverity = 'INFO'
  ) {
    const userId = req.user?.id;
    const ipAddress = req.ip || req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'];
    const sessionId = req.session?.id || req.headers['x-session-id'] as string;

    return this.createAuditLog({
      userId,
      action,
      entityType,
      entityId,
      details,
      severity,
      ipAddress,
      userAgent,
      sessionId,
    });
  }

  /**
   * Log compliance-related action
   */
  async logComplianceAction(
    req: Request,
    action: string,
    entityType: string,
    entityId: string,
    complianceType: ComplianceType,
    details?: any,
    options?: {
      severity?: AuditSeverity;
      actionType?: string;
      correlationId?: string;
      entitySubType?: string;
    }
  ) {
    const userId = req.user?.id;
    const ipAddress = req.ip || req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'];

    return this.createAuditLog({
      userId,
      action,
      entityType,
      entityId,
      details,
      complianceType,
      // Compliance actions default to WARNING because most of them record a
      // refusal or an adverse outcome; a caller that is merely recording a
      // routine sweep (retention, for example) can lower it explicitly.
      severity: options?.severity ?? 'WARNING',
      actionType: options?.actionType,
      correlationId: options?.correlationId,
      entitySubType: options?.entitySubType,
      ipAddress,
      userAgent,
    });
  }

  /**
   * Get audit logs with filters
   */
  async getAuditLogs(filters: {
    userId?: string;
    entityType?: string;
    entityId?: string;
    action?: string;
    severity?: AuditSeverity;
    complianceType?: ComplianceType;
    startDate?: Date;
    endDate?: Date;
    limit?: number;
    offset?: number;
  }) {
    const {
      userId,
      entityType,
      entityId,
      action,
      severity,
      complianceType,
      startDate,
      endDate,
      limit = 50,
      offset = 0,
    } = filters;

    const where: any = {};

    if (userId) where.userId = userId;
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = entityId;
    if (action) where.action = { contains: action, mode: 'insensitive' };
    if (severity) where.severity = severity;
    if (complianceType) where.complianceType = complianceType;

    if (startDate || endDate) {
      where.timestamp = {};
      if (startDate) where.timestamp.gte = startDate;
      if (endDate) where.timestamp.lte = endDate;
    }

    const [logs, total] = await Promise.all([
      prisma.auditEntry.findMany({
        where,
        include: {
          User: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              role: true,
            },
          },
        },
        orderBy: { timestamp: 'desc' },
        take: limit,
        skip: offset,
      }),
      prisma.auditEntry.count({ where }),
    ]);

    return {
      logs,
      total,
      limit,
      offset,
      hasMore: offset + limit < total,
    };
  }

  /**
   * Get audit logs for a specific entity
   */
  async getEntityAuditTrail(entityType: string, entityId: string, limit = 100) {
    return prisma.auditEntry.findMany({
      where: {
        entityType,
        entityId,
      },
      include: {
        User: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
      take: limit,
    });
  }

  /**
   * Get every audit entry that belongs to one correlation chain, oldest first.
   *
   * A correlationId links the steps of one multi-step operation (screening ->
   * decision -> adverse action, ledger postings, ...). Ordering is ascending on
   * the entry timestamp so the result reads as the chain happened.
   */
  async getCorrelationTrail(correlationId: string) {
    return prisma.auditEntry.findMany({
      where: { correlationId },
      include: {
        User: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
          },
        },
      },
      orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Record a correction to an existing audit entry.
   *
   * AuditEntry is append-only: the original row is NEVER updated or deleted.
   * Instead this appends a new entry whose `details` point back at the row being
   * corrected (`correctsEntryId`), copying `correlationId`, `entityType` and
   * `entityId` so the correction stays on the same trail.
   *
   * @throws AuditServiceError 404 when the target entry does not exist
   * @throws AuditServiceError 400 when the reason is blank
   */
  async recordCorrection(
    entryId: string,
    actorId: string | null,
    reason: string,
    correctedFields?: unknown
  ) {
    const original = await prisma.auditEntry.findUnique({
      where: { id: entryId },
    });

    if (!original) {
      throw new AuditServiceError(404, 'Audit entry not found');
    }

    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new AuditServiceError(400, 'Correction reason is required');
    }

    return prisma.auditEntry.create({
      data: {
        userId: actorId,
        action: 'AUDIT_CORRECTION',
        actionType: 'CORRECTION',
        entityType: original.entityType,
        entityId: original.entityId,
        entitySubType: original.entitySubType,
        correlationId: original.correlationId,
        details: {
          correctsEntryId: original.id,
          reason: trimmedReason,
          correctedFields: correctedFields === undefined ? null : correctedFields,
        },
        severity: 'WARNING',
        timestamp: new Date(),
      },
    });
  }

  /**
   * Get audit statistics
   */
  async getAuditStats(filters: {
    startDate?: Date;
    endDate?: Date;
    userId?: string;
  }) {
    const { startDate, endDate, userId } = filters;

    const where: any = {};

    if (userId) where.userId = userId;
    if (startDate || endDate) {
      where.timestamp = {};
      if (startDate) where.timestamp.gte = startDate;
      if (endDate) where.timestamp.lte = endDate;
    }

    const [
      totalLogs,
      bySeverity,
      byAction,
      byEntityType,
    ] = await Promise.all([
      prisma.auditEntry.count({ where }),
      prisma.auditEntry.groupBy({
        by: ['severity'],
        where,
        _count: true,
      }),
      prisma.auditEntry.groupBy({
        by: ['action'],
        where,
        _count: true,
        orderBy: { _count: { action: 'desc' } },
        take: 10,
      }),
      prisma.auditEntry.groupBy({
        by: ['entityType'],
        where,
        _count: true,
        orderBy: { _count: { entityType: 'desc' } },
        take: 10,
      }),
    ]);

    return {
      totalLogs,
      bySeverity: bySeverity.map(s => ({
        severity: s.severity,
        count: s._count,
      })),
      topActions: byAction.map(a => ({
        action: a.action,
        count: a._count,
      })),
      topEntityTypes: byEntityType.map(e => ({
        entityType: e.entityType,
        count: e._count,
      })),
    };
  }

  /**
   * Delete old audit logs (for cleanup/retention policies)
   */
  async deleteOldLogs(olderThanDays: number) {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

    const result = await prisma.auditEntry.deleteMany({
      where: {
        timestamp: {
          lt: cutoffDate,
        },
      },
    });

    return {
      deleted: result.count,
      cutoffDate,
    };
  }

  /**
   * Run the retention cleanup for every active auto-delete policy.
   *
   * Only data types this service owns are handled (currently `audit_logs`,
   * reusing {@link deleteOldLogs}); other auto-delete policies are reported as
   * skipped rather than guessed at. The return value is a plain,
   * JSON-serializable object because the cleanup scheduler persists it inside
   * an audit-log event's `details`.
   */
  async runFullDataRetentionCleanup() {
    const startedAt = Date.now();

    const policies = await prisma.dataRetentionPolicy.findMany({
      where: { isActive: true, autoDelete: true },
      orderBy: { dataType: 'asc' },
    });

    const deletedCounts: Record<string, number> = {};
    const appliedPolicies: Array<{
      dataType: string;
      retentionPeriodDays: number;
      cutoffDate: string;
    }> = [];
    const skippedPolicies: Array<{ dataType: string; reason: string }> = [];

    for (const policy of policies) {
      if (policy.dataType === 'audit_logs') {
        const { deleted, cutoffDate } = await this.deleteOldLogs(policy.retentionPeriod);
        deletedCounts[policy.dataType] = (deletedCounts[policy.dataType] ?? 0) + deleted;
        appliedPolicies.push({
          dataType: policy.dataType,
          retentionPeriodDays: policy.retentionPeriod,
          cutoffDate: cutoffDate.toISOString(),
        });
      } else {
        skippedPolicies.push({
          dataType: policy.dataType,
          reason: 'No cleanup handler in AuditService for this data type',
        });
      }
    }

    return {
      deletedCounts,
      totalDeleted: Object.values(deletedCounts).reduce((sum, count) => sum + count, 0),
      appliedPolicies,
      skippedPolicies,
      durationMs: Date.now() - startedAt,
      executedAt: new Date().toISOString(),
    };
  }

  /**
   * Snapshot of audit-log volume plus the currently configured retention
   * policies.
   *
   * Used by the cleanup scheduler for its weekly report; the returned object is
   * JSON-serializable (dates are rendered as ISO strings).
   */
  async getDataRetentionStatistics() {
    const [totalEntries, timestampRange, bySeverity, retentionPolicies] = await Promise.all([
      prisma.auditEntry.count(),
      prisma.auditEntry.aggregate({
        _min: { timestamp: true },
        _max: { timestamp: true },
      }),
      prisma.auditEntry.groupBy({
        by: ['severity'],
        _count: true,
      }),
      prisma.dataRetentionPolicy.findMany({
        where: { isActive: true },
        orderBy: { dataType: 'asc' },
      }),
    ]);

    return {
      totalEntries,
      oldestEntry: timestampRange._min.timestamp?.toISOString() ?? null,
      newestEntry: timestampRange._max.timestamp?.toISOString() ?? null,
      bySeverity: bySeverity.map(entry => ({
        severity: entry.severity,
        count: entry._count,
      })),
      retentionPolicies: retentionPolicies.map(policy => ({
        dataType: policy.dataType,
        retentionPeriodDays: policy.retentionPeriod,
        autoDelete: policy.autoDelete,
        complianceType: policy.complianceType,
        lastUpdatedAt: policy.updatedAt.toISOString(),
      })),
      generatedAt: new Date().toISOString(),
    };
  }
}

export const auditService = new AuditService();
