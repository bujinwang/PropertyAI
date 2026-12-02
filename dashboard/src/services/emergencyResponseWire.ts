import type { EmergencyAlert, EmergencyContact, AlertUpdate } from '../types/emergency-response';

/**
 * Adapter between the persistent backend wire format and the dashboard's
 * EmergencyAlert / EmergencyContact view models.
 *
 * The backend stores records against a Rental and exposes flat rows (rentalId,
 * reportedById, status/priority/type enums). The dashboard components consume a
 * richer nested shape (location.address, reportedBy.name, timestamp, updates[]).
 * Keeping the translation here means neither side needs speculative fields in
 * its own model, and the backend response is never silently trusted as the
 * client type.
 */

const ALERT_TYPE_MAP: Record<string, EmergencyAlert['type']> = {
  FIRE: 'fire', MEDICAL: 'medical', SECURITY: 'security',
  MAINTENANCE: 'maintenance', WEATHER: 'weather', OTHER: 'other',
};
const PRIORITY_MAP: Record<string, EmergencyAlert['priority']> = {
  LOW: 'low', MEDIUM: 'medium', HIGH: 'high', CRITICAL: 'critical',
};
const STATUS_MAP: Record<string, EmergencyAlert['status']> = {
  ACTIVE: 'active', ACKNOWLEDGED: 'acknowledged', IN_PROGRESS: 'in_progress', RESOLVED: 'resolved',
};

export function fromWireAlert(row: any): EmergencyAlert {
  const updates: AlertUpdate[] = (row.Updates ?? []).map((u: any) => ({
    id: u.id,
    timestamp: new Date(u.createdAt),
    message: u.message,
    updatedBy: { id: u.updatedById, name: u.updatedById, role: 'staff' },
    status: STATUS_MAP[u.status] as EmergencyAlert['status'] | undefined,
  }));
  return {
    id: row.id,
    type: ALERT_TYPE_MAP[row.type] ?? 'other',
    title: row.title,
    description: row.description,
    location: {
      propertyId: row.rentalId,
      propertyName: row.rentalId,
      address: '',
    },
    priority: PRIORITY_MAP[row.priority] ?? 'medium',
    status: STATUS_MAP[row.status] ?? 'active',
    timestamp: new Date(row.createdAt),
    reportedBy: {
      id: row.reportedById,
      name: row.reportedById,
      role: 'staff',
    },
    ...(row.assignedToId ? {
      assignedTo: { id: row.assignedToId, name: row.assignedToId, role: 'staff', contact: '' },
    } : {}),
    ...(row.estimatedResolution ? { estimatedResolution: new Date(row.estimatedResolution) } : {}),
    updates,
  };
}

export function fromWireContact(row: any): EmergencyContact {
  const availability = typeof row.availability === 'string'
    ? (() => { try { return JSON.parse(row.availability); } catch { return undefined; } })()
    : row.availability;
  const specialties = typeof row.specialties === 'string'
    ? (() => { try { return JSON.parse(row.specialties); } catch { return []; } })()
    : row.specialties ?? [];
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    ...(row.department ? { department: row.department } : {}),
    phone: row.phone,
    ...(row.email ? { email: row.email } : {}),
    ...(row.alternatePhone ? { alternatePhone: row.alternatePhone } : {}),
    availability: {
      hours: availability?.hours ?? '24/7',
      timezone: availability?.timezone ?? 'UTC',
      onCall: availability?.onCall ?? row.isActive ?? true,
    },
    specialties: Array.isArray(specialties) ? specialties : [],
    priority: row.priority ?? 1,
  };
}
