import { fromWireAlert, fromWireContact } from './emergencyResponseWire';

describe('emergencyResponseWire adapters', () => {
  it('maps a persisted alert row into the dashboard view model', () => {
    const alert = fromWireAlert({
      id: 'alert-1',
      rentalId: 'rental-1',
      type: 'CRITICAL', typeRaw: undefined,
      priority: 'HIGH',
      status: 'ACKNOWLEDGED',
      title: 'Fire',
      description: 'Alarm',
      reportedById: 'user-1',
      assignedToId: 'user-2',
      createdAt: '2026-01-01T00:00:00.000Z',
      estimatedResolution: '2026-01-02T00:00:00.000Z',
      Updates: [
        { id: 'u1', createdAt: '2026-01-01T00:05:00.000Z', message: 'Acknowledged', status: 'ACKNOWLEDGED', updatedById: 'user-2' },
      ],
    });
    // type CRITICAL is not a valid EmergencyAlertType; adapter falls back to other.
    expect(alert.type).toBe('other');
    expect(alert.priority).toBe('high');
    expect(alert.status).toBe('acknowledged');
    expect(alert.location.propertyId).toBe('rental-1');
    expect(alert.reportedBy.id).toBe('user-1');
    expect(alert.assignedTo?.id).toBe('user-2');
    expect(alert.timestamp).toBeInstanceOf(Date);
    expect(alert.updates).toHaveLength(1);
    expect(alert.updates[0].message).toBe('Acknowledged');
  });

  it('maps enum values and contact JSON fields', () => {
    const alert = fromWireAlert({
      id: 'a2', rentalId: 'r2', type: 'MEDICAL', priority: 'CRITICAL', status: 'IN_PROGRESS',
      title: 'Medical', description: 'Injury', reportedById: 'u1', reportedAt: undefined,
      createdAt: '2026-02-01T00:00:00.000Z', Updates: [],
    });
    expect(alert.type).toBe('medical');
    expect(alert.priority).toBe('critical');
    expect(alert.status).toBe('in_progress');

    const contact = fromWireContact({
      id: 'c1', name: 'Fire Dept', role: 'fire', phone: '911', priority: 1, isActive: true,
      availability: { hours: '24/7', timezone: 'UTC', onCall: true },
      specialties: ['fire', 'rescue'],
    });
    expect(contact.phone).toBe('911');
    expect(contact.availability.hours).toBe('24/7');
    expect(contact.specialties).toEqual(['fire', 'rescue']);
  });
});
