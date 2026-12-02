import { Request, Response } from 'express';
import {
  EmergencyAlertPriority,
  EmergencyAlertStatus,
  EmergencyAlertType,
  EmergencyChatType,
  EmergencyCommunicationType,
  EmergencyServiceType,
  EmergencyServicesReportStatus,
  EmergencyServicesUpdateType,
  Prisma,
  UserRole,
} from '@prisma/client';
import { prisma } from '../config/database';
import {
  badRequest,
  caller,
  isOperator,
  listQuery,
  notFound,
  requireRentalRead,
  requireRentalWrite,
} from '../services/emergencyResponseAuth';

/**
 * Persistent emergency-response API.
 *
 * The previous version of this controller returned hardcoded fixtures and
 * console.logged writes. Every handler here reads/writes real rows, scoped to
 * the Rental tenancy boundary via services/emergencyResponseAuth.ts. Reads
 * accept managers/owners/admins and tenants with a lease on the rental; writes
 * require manager/owner/admin. Tenants may post chat messages and reports,
 * always attributed to the authenticated caller.
 */

const ALERT_SELECT = {
  id: true,
  rentalId: true,
  maintenanceRequestId: true,
  type: true,
  title: true,
  description: true,
  priority: true,
  status: true,
  reportedById: true,
  assignedToId: true,
  estimatedResolution: true,
  createdAt: true,
  updatedAt: true,
} as const;

function asString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(field + ' must be a non-empty string');
  }
  return value.trim();
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(field + ' must be one of: ' + allowed.join(', '));
  }
  return value as T;
}

function enumList<T extends string>(value: unknown, allowed: readonly T[], field: string): T[] | undefined {
  const values = listQuery(value);
  if (!values) return undefined;
  return values.map((v) => asEnum(v.toUpperCase() as T, allowed, field)).filter((v): v is T => !!v);
}

function handleError(res: Response, error: unknown) {
  if (error instanceof Error && /must be|required|invalid/i.test(error.message)) {
    return badRequest(res, error.message);
  }
  // Do not leak Prisma/DB internals to clients; log server-side instead.
  console.error('[emergency-response]', error);
  return res.status(500).json({ message: 'Internal server error' });
}

async function alertRentalId(alertId: string): Promise<string | null> {
  const alert = await prisma.emergencyAlert.findUnique({
    where: { id: alertId },
    select: { rentalId: true },
  });
  return alert?.rentalId ?? null;
}

/** Verify an alert reference belongs to the same rental as the write. */
async function alertMatchesRental(alertId: unknown, rentalId: string): Promise<boolean> {
  if (alertId === undefined || alertId === null || alertId === '') return true;
  const id = asString(alertId, 'alertId');
  if (!id) return false;
  const alert = await prisma.emergencyAlert.findUnique({
    where: { id },
    select: { rentalId: true },
  });
  return !!alert && alert.rentalId === rentalId;
}

async function rentalIdFor(req: Request, res: Response, source: 'body' | 'query'): Promise<string | null> {
  const value = source === 'body'
    ? req.body?.rentalId ?? req.body?.propertyId
    : req.query?.rentalId ?? req.query?.propertyId;
  const rentalId = asString(value as unknown, 'rentalId');
  if (!rentalId) {
    badRequest(res, 'rentalId is required');
    return null;
  }
  return rentalId;
}

// --- Alerts ---------------------------------------------------------------

export const getAlerts = async (req: Request, res: Response) => {
  try {
    const user = caller(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });

    const where: Prisma.EmergencyAlertWhereInput = {};
    const rentalId = typeof req.query.rentalId === 'string' ? req.query.rentalId : undefined;
    if (rentalId) {
      if (!(await requireRentalRead(req, res, rentalId))) return;
      where.rentalId = rentalId;
    } else if (user.role !== UserRole.ADMIN) {
      // Only platform admins may list across all rentals. Managers/owners see
      // only rentals they manage/own/create; tenants see only leased rentals.
      if (isOperator(user)) {
        const rentals = await prisma.rental.findMany({
          where: { OR: [{ managerId: user.id }, { ownerId: user.id }, { createdById: user.id }] },
          select: { id: true },
        });
        where.rentalId = { in: rentals.map((r) => r.id) };
      } else {
        const leases = await prisma.lease.findMany({
          where: { tenantId: user.id },
          select: { rentalId: true },
        });
        where.rentalId = { in: leases.map((l) => l.rentalId) };
      }
    }

    const statuses = enumList(req.query.status, [
      EmergencyAlertStatus.ACTIVE, EmergencyAlertStatus.ACKNOWLEDGED,
      EmergencyAlertStatus.IN_PROGRESS, EmergencyAlertStatus.RESOLVED,
    ], 'status');
    if (statuses) where.status = { in: statuses };
    const priorities = enumList(req.query.priority, [
      EmergencyAlertPriority.LOW, EmergencyAlertPriority.MEDIUM,
      EmergencyAlertPriority.HIGH, EmergencyAlertPriority.CRITICAL,
    ], 'priority');
    if (priorities) where.priority = { in: priorities };
    const types = enumList(req.query.type, Object.values(EmergencyAlertType), 'type');
    if (types) where.type = { in: types };

    const alerts = await prisma.emergencyAlert.findMany({
      where,
      select: ALERT_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return res.json(alerts);
  } catch (error) {
    return handleError(res, error);
  }
};

export const getAlert = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.id);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalRead(req, res, rentalId))) return;
    const alert = await prisma.emergencyAlert.findUnique({
      where: { id: req.params.id },
      select: {
        ...ALERT_SELECT,
        Updates: { orderBy: { createdAt: 'asc' } },
        ChatMessages: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!alert) return notFound(res, 'Alert');
    return res.json(alert);
  } catch (error) {
    return handleError(res, error);
  }
};

export const createAlert = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'body');
    if (!rentalId) return;
    if (!(await requireRentalWrite(req, res, rentalId))) return;

    const title = asString(req.body?.title, 'title');
    const description = asString(req.body?.description, 'description');
    if (!title || !description) return badRequest(res, 'title and description are required');
    const type = asEnum(req.body?.type, Object.values(EmergencyAlertType), 'type') ?? EmergencyAlertType.OTHER;
    const priority = asEnum(req.body?.priority, Object.values(EmergencyAlertPriority), 'priority') ?? EmergencyAlertPriority.MEDIUM;
    const maintenanceRequestId = req.body?.maintenanceRequestId || undefined;
    if (maintenanceRequestId) {
      const mr = await prisma.maintenanceRequest.findUnique({
        where: { id: asString(maintenanceRequestId, 'maintenanceRequestId')! },
        select: { rentalId: true },
      });
      if (!mr || mr.rentalId !== rentalId) return badRequest(res, 'maintenanceRequestId must belong to the same rental');
    }

    const alert = await prisma.emergencyAlert.create({
      data: {
        rentalId,
        title,
        description,
        type,
        priority,
        reportedById: caller(req)!.id,
        maintenanceRequestId,
        estimatedResolution: req.body?.estimatedResolution ? new Date(req.body.estimatedResolution) : undefined,
      },
      select: ALERT_SELECT,
    });
    return res.status(201).json(alert);
  } catch (error) {
    return handleError(res, error);
  }
};

export const updateAlertStatus = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.id);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalWrite(req, res, rentalId))) return;
    const status = asEnum(req.body?.status, Object.values(EmergencyAlertStatus), 'status');
    if (!status) return badRequest(res, 'status is required');
    const message = asString(req.body?.message, 'message');

    const alert = await prisma.emergencyAlert.update({
      where: { id: req.params.id },
      data: {
        status,
        Updates: message ? { create: { message, status, updatedById: caller(req)!.id } } : undefined,
      },
      select: ALERT_SELECT,
    });
    return res.json(alert);
  } catch (error) {
    return handleError(res, error);
  }
};

export const assignAlert = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.id);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalWrite(req, res, rentalId))) return;
    const assigneeId = asString(req.body?.assigneeId, 'assigneeId');
    if (!assigneeId) return badRequest(res, 'assigneeId is required');
    const assignee = await prisma.user.findUnique({ where: { id: assigneeId }, select: { id: true } });
    if (!assignee) return notFound(res, 'Assignee');

    const alert = await prisma.emergencyAlert.update({
      where: { id: req.params.id },
      data: { assignedToId: assigneeId },
      select: ALERT_SELECT,
    });
    return res.json(alert);
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Contacts -------------------------------------------------------------

export const getEmergencyContacts = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'query');
    if (!rentalId) return;
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
    const contacts = await prisma.emergencyContact.findMany({
      where: {
        rentalId,
        isActive: true,
        ...(search ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { role: { contains: search, mode: 'insensitive' } },
          ],
        } : {}),
      },
      orderBy: [{ priority: 'asc' }, { name: 'asc' }],
    });
    return res.json(contacts);
  } catch (error) {
    return handleError(res, error);
  }
};

export const createEmergencyContact = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'body');
    if (!rentalId) return;
    if (!(await requireRentalWrite(req, res, rentalId))) return;

    const name = asString(req.body?.name, 'name');
    const role = asString(req.body?.role, 'role');
    const phone = asString(req.body?.phone, 'phone');
    if (!name || !role || !phone) return badRequest(res, 'name, role and phone are required');

    const contact = await prisma.emergencyContact.create({
      data: {
        rentalId,
        name,
        role,
        phone,
        department: req.body?.department || undefined,
        email: req.body?.email || undefined,
        alternatePhone: req.body?.alternatePhone || undefined,
        availability: req.body?.availability ?? undefined,
        specialties: req.body?.specialties ?? undefined,
        priority: req.body?.priority ?? 1,
      },
    });
    return res.status(201).json(contact);
  } catch (error) {
    return handleError(res, error);
  }
};

async function contactRentalId(id: string): Promise<string | null> {
  const contact = await prisma.emergencyContact.findUnique({ where: { id }, select: { rentalId: true } });
  return contact?.rentalId ?? null;
}

export const updateEmergencyContact = async (req: Request, res: Response) => {
  try {
    const rentalId = await contactRentalId(req.params.id);
    if (!rentalId) return notFound(res, 'Contact');
    if (!(await requireRentalWrite(req, res, rentalId))) return;

    const allowed: Prisma.EmergencyContactUpdateInput = {};
    for (const field of ['name', 'role', 'department', 'phone', 'email', 'alternatePhone', 'availability', 'specialties', 'priority', 'isActive'] as const) {
      if (req.body?.[field] !== undefined) (allowed as any)[field] = req.body[field];
    }
    // rentalId is deliberately not mass-assignable: a contact cannot be moved
    // into another landlord's rental through this endpoint.
    const contact = await prisma.emergencyContact.update({
      where: { id: req.params.id },
      data: allowed,
    });
    return res.json(contact);
  } catch (error) {
    return handleError(res, error);
  }
};

export const deleteEmergencyContact = async (req: Request, res: Response) => {
  try {
    const rentalId = await contactRentalId(req.params.id);
    if (!rentalId) return notFound(res, 'Contact');
    if (!(await requireRentalWrite(req, res, rentalId))) return;
    await prisma.emergencyContact.delete({ where: { id: req.params.id } });
    return res.status(204).send();
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Protocols ------------------------------------------------------------

export const getResponseProtocols = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'query');
    if (!rentalId) return;
    if (!(await requireRentalRead(req, res, rentalId))) return;
    const protocols = await prisma.emergencyProtocol.findMany({
      where: { rentalId },
      include: { steps: { orderBy: { order: 'asc' } } },
    });
    return res.json(protocols);
  } catch (error) {
    return handleError(res, error);
  }
};

export const updateResponseStep = async (req: Request, res: Response) => {
  try {
    const step = await prisma.emergencyProtocolStep.findUnique({
      where: { id: req.params.stepId },
    });
    if (!step || step.protocolId !== req.params.protocolId) return notFound(res, 'Protocol step');
    const protocol = await prisma.emergencyProtocol.findUnique({
      where: { id: step.protocolId },
      select: { rentalId: true },
    });
    if (!protocol) return notFound(res, 'Protocol step');
    if (!(await requireRentalWrite(req, res, protocol.rentalId))) return;

    const completed = req.body?.completed;
    if (typeof completed !== 'boolean') return badRequest(res, 'completed must be a boolean');
    const updated = await prisma.emergencyProtocolStep.update({
      where: { id: step.id },
      data: {
        completed,
        completedById: completed ? caller(req)!.id : null,
        completedAt: completed ? new Date() : null,
      },
    });
    return res.json(updated);
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Incident reports -----------------------------------------------------

export const createIncidentReport = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'body');
    if (!rentalId) return;
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const title = asString(req.body?.title, 'title');
    const description = asString(req.body?.description, 'description');
    if (!title || !description) return badRequest(res, 'title and description are required');
    if (!(await alertMatchesRental(req.body?.alertId, rentalId))) {
      return badRequest(res, 'alertId must belong to the same rental');
    }

    const report = await prisma.emergencyIncidentReport.create({
      data: {
        rentalId,
        title,
        description,
        alertId: req.body?.alertId || undefined,
        details: req.body?.details ?? undefined,
        reportedById: caller(req)!.id,
      },
    });
    return res.status(201).json(report);
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Emergency services reports ------------------------------------------
// There is no live 911 integration. These handlers persist the report and its
// communication record; they never claim a call was actually placed.

export const reportToEmergencyServices = async (req: Request, res: Response) => {
  try {
    const rentalId = await rentalIdFor(req, res, 'body');
    if (!rentalId) return;
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const serviceType = asEnum(req.body?.serviceType, Object.values(EmergencyServiceType), 'serviceType');
    if (!serviceType) return badRequest(res, 'serviceType is required');
    if (!(await alertMatchesRental(req.body?.alertId, rentalId))) {
      return badRequest(res, 'alertId must belong to the same rental');
    }

    const report = await prisma.emergencyServicesReport.create({
      data: {
        rentalId,
        serviceType,
        alertId: req.body?.alertId || undefined,
        details: req.body?.details ?? req.body?.incidentDetails ?? undefined,
        referenceNumber: req.body?.referenceNumber || undefined,
        reportedById: caller(req)!.id,
        Updates: {
          create: {
            type: EmergencyServicesUpdateType.DISPATCH,
            message: 'Emergency services report recorded',
          },
        },
      },
      include: { Updates: true, Communications: true },
    });
    return res.status(201).json(report);
  } catch (error) {
    return handleError(res, error);
  }
};

export const getEmergencyServicesReport = async (req: Request, res: Response) => {
  try {
    // Authorize by the report's own rental, never by the linked alert's rental:
    // a caller could have linked a report from another rental to an alert they
    // can read. A mismatch is treated as "not found" to avoid disclosure.
    const report = await prisma.emergencyServicesReport.findFirst({
      where: { alertId: req.params.alertId },
      orderBy: { reportedAt: 'desc' },
      include: { Updates: true, Communications: true },
    });
    if (!report) return res.json(null);
    if (!(await requireRentalRead(req, res, report.rentalId))) return;
    return res.json(report);
  } catch (error) {
    return handleError(res, error);
  }
};

async function servicesReportRentalId(reportId: string): Promise<string | null> {
  const report = await prisma.emergencyServicesReport.findUnique({
    where: { id: reportId },
    select: { rentalId: true },
  });
  return report?.rentalId ?? null;
}

export const updateEmergencyServicesStatus = async (req: Request, res: Response) => {
  try {
    const rentalId = await servicesReportRentalId(req.params.reportId);
    if (!rentalId) return notFound(res, 'Report');
    if (!(await requireRentalWrite(req, res, rentalId))) return;
    const status = asEnum(req.body?.status, Object.values(EmergencyServicesReportStatus), 'status');
    if (!status) return badRequest(res, 'status is required');

    const report = await prisma.emergencyServicesReport.update({
      where: { id: req.params.reportId },
      data: {
        status,
        Updates: {
          create: {
            type: EmergencyServicesUpdateType.STATUS_CHANGE,
            message: String(status),
          },
        },
      },
      include: { Updates: true, Communications: true },
    });
    return res.json(report);
  } catch (error) {
    return handleError(res, error);
  }
};

export const addCommunicationLogEntry = async (req: Request, res: Response) => {
  try {
    const rentalId = await servicesReportRentalId(req.params.reportId);
    if (!rentalId) return notFound(res, 'Report');
    const user = caller(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const type = asEnum(req.body?.type, Object.values(EmergencyCommunicationType), 'type');
    if (!type) return badRequest(res, 'type is required');
    const message = asString(req.body?.message, 'message');
    if (!message) return badRequest(res, 'message is required');

    const entry = await prisma.emergencyServicesCommunication.create({
      data: {
        reportId: req.params.reportId,
        type,
        message,
        operatorId: user.id,
        duration: req.body?.duration ?? undefined,
      },
    });
    return res.status(201).json(entry);
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Chat and voice notes -------------------------------------------------

export const getChatMessages = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.alertId);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalRead(req, res, rentalId))) return;
    const messages = await prisma.emergencyChatMessage.findMany({
      where: { alertId: req.params.alertId },
      orderBy: { createdAt: 'asc' },
    });
    return res.json(messages);
  } catch (error) {
    return handleError(res, error);
  }
};

export const sendChatMessage = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.alertId);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const message = asString(req.body?.message, 'message');
    if (!message) return badRequest(res, 'message is required');
    const type = asEnum(req.body?.type, Object.values(EmergencyChatType), 'type') ?? EmergencyChatType.TEXT;

    const created = await prisma.emergencyChatMessage.create({
      data: {
        alertId: req.params.alertId,
        senderId: caller(req)!.id,
        message,
        type,
        attachments: req.body?.attachments ?? undefined,
        readBy: [],
      },
    });
    return res.status(201).json(created);
  } catch (error) {
    return handleError(res, error);
  }
};

export const uploadVoiceNote = async (req: Request, res: Response) => {
  try {
    const rentalId = await alertRentalId(req.params.alertId);
    if (!rentalId) return notFound(res, 'Alert');
    if (!(await requireRentalRead(req, res, rentalId))) return;

    const file = (req as any).file as { buffer?: Buffer; originalname?: string; mimetype?: string } | undefined;
    if (!file?.buffer) return badRequest(res, 'audio file is required');
    const mime = (file.mimetype || '').toLowerCase();
    if (!mime.startsWith('audio/')) return badRequest(res, 'only audio files are accepted');
    const duration = Number(req.body?.duration) || 0;

    const note = await prisma.emergencyVoiceNote.create({
      data: {
        alertId: req.params.alertId,
        senderId: caller(req)!.id,
        // Persist bytes as a data URL. Object storage is intentionally not
        // assumed; the record is real and retrievable without a fake URL.
        audioUrl: 'data:' + mime + ';base64,' + file.buffer.toString('base64'),
        duration,
        transcription: req.body?.transcription || undefined,
      },
    });
    return res.status(201).json(note);
  } catch (error) {
    return handleError(res, error);
  }
};

// --- Notification configuration ------------------------------------------

export const updateNotificationConfig = async (req: Request, res: Response) => {
  try {
    const user = caller(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    const data = {
      alertTypes: req.body?.alertTypes ?? undefined,
      priorities: req.body?.priorities ?? undefined,
      properties: req.body?.properties ?? undefined,
      methods: req.body?.methods ?? undefined,
      schedule: req.body?.schedule ?? undefined,
      escalation: req.body?.escalation ?? undefined,
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : true,
    };
    const config = await prisma.emergencyNotificationConfig.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...data },
      update: data,
    });
    return res.json(config);
  } catch (error) {
    return handleError(res, error);
  }
};

export const getNotificationConfig = async (req: Request, res: Response) => {
  try {
    const user = caller(req);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    if (req.params.userId !== user.id && user.role !== UserRole.ADMIN) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    const config = await prisma.emergencyNotificationConfig.findUnique({
      where: { userId: req.params.userId },
    });
    if (!config) return res.json(null);
    return res.json(config);
  } catch (error) {
    return handleError(res, error);
  }
};
