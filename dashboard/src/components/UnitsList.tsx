import React, { useState } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  IconButton,
  Typography,
  Box,
  Alert,
} from '@mui/material';
import EditIcon from '@mui/icons-material/Edit';
import DeleteIcon from '@mui/icons-material/Delete';
import AssignmentIcon from '@mui/icons-material/Assignment';
import { Unit, dashboardService } from '../services/dashboardService';

import AssignmentModal from './AssignmentModal';

interface UnitsListProps {
  units: Unit[];
  propertyId: string;
  onEdit: (unit: Unit) => void;
  onDelete: (unitId: string) => void;
  onAssignmentChange?: () => void; // Callback for parent to refetch data
}

const TENANT_STATUS_LABELS: Record<Unit['occupancyStatus'], string> = {
  occupied: 'Occupied',
  vacant: 'Vacant',
  maintenance: 'Maintenance',
};

const UnitsList: React.FC<UnitsListProps> = ({ units, propertyId, onEdit, onDelete, onAssignmentChange }) => {
  const [openAssignModal, setOpenAssignModal] = useState(false);
  const [assignMode, setAssignMode] = useState<'assign' | 'unassign'>('assign');
  const [currentUnitId, setCurrentUnitId] = useState<string | undefined>();
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignSaving, setAssignSaving] = useState(false);

  interface AssignmentSubmitPayload {
    tenantId?: string;
    unitId?: string;
    leaseStart?: Date | string | null;
    leaseEnd?: Date | string | null;
    mode: 'assign' | 'unassign' | 'bulk';
  }

  const toDate = (value?: Date | string | null): Date | undefined => {
    if (!value) return undefined;
    return value instanceof Date ? value : new Date(value);
  };

  const handleAssignSubmit = async (data: AssignmentSubmitPayload) => {
    if (assignSaving) return;
    setAssignSaving(true);
    setAssignError(null);

    try {
      if (data.mode === 'assign') {
        const unitId = data.unitId || currentUnitId;
        const leaseStart = toDate(data.leaseStart);

        if (!unitId || !data.tenantId || !leaseStart) {
          throw new Error('A tenant, a unit and a lease start date are required.');
        }

        await dashboardService.assignTenantToUnit(
          data.tenantId,
          unitId,
          leaseStart,
          toDate(data.leaseEnd)
        );
      } else {
        if (!currentUnitId) {
          throw new Error('No unit selected.');
        }

        const assignments = await dashboardService.getAssignments();
        const active = assignments.find(
          assignment => assignment.unitId === currentUnitId && assignment.status === 'active'
        );

        if (!active) {
          throw new Error('No active assignment found for this unit.');
        }

        await dashboardService.unassignTenant(active.id);
      }

      setOpenAssignModal(false);
      setCurrentUnitId(undefined);

      // Trigger parent callback to refetch data / invalidate queries
      if (onAssignmentChange) {
        onAssignmentChange();
      }
    } catch (error) {
      setAssignError(error instanceof Error ? error.message : 'Assignment failed.');
    } finally {
      setAssignSaving(false);
    }
  };

  if (units.length === 0) {
    return (
      <Box sx={{ textAlign: 'center', py: 4 }}>
        <Typography variant="body2" color="text.secondary">
          No units available for this property.
        </Typography>
      </Box>
    );
  }

  return (
    <>
      {assignError && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setAssignError(null)}>
          {assignError}
        </Alert>
      )}
      <TableContainer component={Paper}>
        <Table aria-label="units table">
          <TableHead>
            <TableRow>
              <TableCell>Unit Number</TableCell>
              <TableCell>Type</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Tenant</TableCell>
              <TableCell>Rent ($)</TableCell>
              <TableCell>Bedrooms</TableCell>
              <TableCell>Bathrooms</TableCell>
              <TableCell>Sq Ft</TableCell>
              <TableCell>Description</TableCell>
              <TableCell>Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {units.map((unit) => (
              <TableRow key={unit.id} hover>
                <TableCell>{unit.unitNumber}</TableCell>
                <TableCell>{unit.type}</TableCell>
                <TableCell>{unit.occupancyStatus}</TableCell>
                <TableCell>{TENANT_STATUS_LABELS[unit.occupancyStatus]}</TableCell>
                <TableCell>
                  ${unit.rentAmount.toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </TableCell>
                <TableCell>{unit.bedrooms || '-'}</TableCell>
                <TableCell>{unit.bathrooms || '-'}</TableCell>
                <TableCell>{unit.squareFeet || '-'}</TableCell>
                <TableCell>{unit.description ? unit.description.substring(0, 50) + '...' : '-'}</TableCell>
                <TableCell>
                  <IconButton
                    onClick={() => onEdit(unit)}
                    color="primary"
                    size="small"
                    aria-label={`Edit unit ${unit.unitNumber}`}
                  >
                    <EditIcon />
                  </IconButton>
                  <IconButton
                    onClick={() => onDelete(unit.id)}
                    color="error"
                    size="small"
                    aria-label={`Delete unit ${unit.unitNumber}`}
                  >
                    <DeleteIcon />
                  </IconButton>
                  {unit.occupancyStatus === 'vacant' && (
                    <IconButton
                      onClick={() => {
                        setCurrentUnitId(unit.id);
                        setAssignMode('assign');
                        setOpenAssignModal(true);
                      }}
                      color="primary"
                      size="small"
                      aria-label="Assign tenant"
                    >
                      <AssignmentIcon />
                    </IconButton>
                  )}
                  {unit.occupancyStatus === 'occupied' && (
                    <IconButton
                      onClick={() => {
                        setCurrentUnitId(unit.id);
                        setAssignMode('unassign');
                        setOpenAssignModal(true);
                      }}
                      color="secondary"
                      size="small"
                      aria-label="Unassign tenant"
                    >
                      <AssignmentIcon />
                    </IconButton>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <AssignmentModal
        open={openAssignModal}
        onClose={() => setOpenAssignModal(false)}
        unitId={currentUnitId}
        mode={assignMode}
        propertyId={propertyId}
        tenantId={undefined}
        onSubmit={handleAssignSubmit}
      />
    </>
  );
};

export default UnitsList;