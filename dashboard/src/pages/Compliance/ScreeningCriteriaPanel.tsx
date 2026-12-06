import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import complianceService from '../../services/complianceService';
import { useAuth } from '../../contexts/AuthContext';
import type {
  CreateScreeningCriteriaPayload,
  ScreeningCriteriaWithRelations,
} from '../../types/compliance';
import { formatDateTime, getErrorMessage, type ToastSeverity } from './utils';

interface ScreeningCriteriaPanelProps {
  rentalId: string;
  showToast: (message: string, severity?: ToastSeverity) => void;
}

interface PublishForm {
  version: string;
  minCreditScore: string;
  maxRentToIncome: string;
  maxEvictions: string;
  criminalPolicy: string;
  petPolicy: string;
  occupancyStandard: string;
}

const emptyForm: PublishForm = {
  version: '',
  minCreditScore: '',
  maxRentToIncome: '',
  maxEvictions: '',
  criminalPolicy: '',
  petPolicy: '',
  occupancyStandard: '',
};

const ScreeningCriteriaPanel: React.FC<ScreeningCriteriaPanelProps> = ({ rentalId, showToast }) => {
  const { user } = useAuth();
  const [criteria, setCriteria] = useState<ScreeningCriteriaWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<PublishForm>(emptyForm);
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    const rows = await complianceService.listCriteria(rentalId);
    setCriteria(rows);
    setLoadError(null);
  }, [rentalId]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setLoading(true);
      try {
        const rows = await complianceService.listCriteria(rentalId);
        if (!cancelled) {
          setCriteria(rows);
          setLoadError(null);
        }
      } catch (error) {
        if (!cancelled) {
          const message = getErrorMessage(error, 'Failed to load screening criteria');
          setLoadError(message);
          showToast(message, 'error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [rentalId, showToast]);

  const openDialog = () => {
    const nextVersion = criteria.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    setForm({ ...emptyForm, version: String(nextVersion) });
    setFormErrors([]);
    setDialogOpen(true);
  };

  const closeDialog = () => {
    if (!publishing) setDialogOpen(false);
  };

  const updateField = (field: keyof PublishForm, value: string) => {
    setForm((previous) => ({ ...previous, [field]: value }));
  };

  const readInteger = (
    raw: string,
    label: string,
    min: number,
    max: number,
    errors: string[]
  ): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < min || value > max) {
      errors.push(label + ' must be a whole number between ' + min + ' and ' + max + '.');
      return undefined;
    }
    return value;
  };

  const buildPayload = (): CreateScreeningCriteriaPayload | null => {
    const errors: string[] = [];
    const version = Number(form.version);

    if (!form.version.trim() || !Number.isInteger(version) || version < 1) {
      errors.push('Version must be a positive whole number.');
    } else if (criteria.some((row) => row.version === version)) {
      errors.push('Version ' + version + ' already exists for this rental.');
    }

    const minCreditScore = readInteger(form.minCreditScore, 'Minimum credit score', 0, 850, errors);
    const maxEvictions = readInteger(form.maxEvictions, 'Maximum evictions', 0, 100, errors);

    let maxRentToIncome: number | undefined;
    const rentToIncomeRaw = form.maxRentToIncome.trim();
    if (rentToIncomeRaw) {
      const parsed = Number(rentToIncomeRaw);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
        errors.push('Max rent-to-income must be a decimal between 0 and 1 (for example 0.30).');
      } else {
        maxRentToIncome = parsed;
      }
    }

    const criminalPolicy = form.criminalPolicy.trim();
    if (criminalPolicy && !/[A-Za-z]/.test(criminalPolicy)) {
      errors.push('Criminal history policy must be free text, not a numeric score.');
    }

    setFormErrors(errors);
    if (errors.length > 0 || !Number.isInteger(version)) return null;

    const payload: CreateScreeningCriteriaPayload = {
      rentalId,
      version,
      writtenById: user?.id ?? '',
    };
    if (minCreditScore !== undefined) payload.minCreditScore = minCreditScore;
    if (maxRentToIncome !== undefined) payload.maxRentToIncome = maxRentToIncome;
    if (maxEvictions !== undefined) payload.maxEvictions = maxEvictions;
    if (criminalPolicy) payload.criminalPolicy = criminalPolicy;
    if (form.petPolicy.trim()) payload.petPolicy = form.petPolicy.trim();
    if (form.occupancyStandard.trim()) payload.occupancyStandard = form.occupancyStandard.trim();
    return payload;
  };

  const handlePublish = async () => {
    const payload = buildPayload();
    if (!payload) return;
    if (!user?.id) {
      showToast('You must be signed in to publish screening criteria.', 'error');
      return;
    }

    setPublishing(true);
    try {
      await complianceService.createCriteria(payload);
      showToast(
        'Screening criteria version ' + payload.version + ' published as inactive.',
        'success'
      );
      setDialogOpen(false);
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to publish screening criteria'), 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleApprove = async (row: ScreeningCriteriaWithRelations) => {
    setApprovingId(row.id);
    try {
      await complianceService.approveCriteria(row.id, rentalId);
      showToast('Screening criteria version ' + row.version + ' approved.', 'success');
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to approve screening criteria'), 'error');
    } finally {
      setApprovingId(null);
    }
  };

  const handleActivate = async (row: ScreeningCriteriaWithRelations) => {
    setActivatingId(row.id);
    try {
      await complianceService.activateCriteria(row.id, rentalId);
      showToast('Screening criteria version ' + row.version + ' is now active.', 'success');
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to activate screening criteria'), 'error');
    } finally {
      setActivatingId(null);
    }
  };

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
        <Box>
          <Typography variant="h6">Screening criteria</Typography>
          <Typography variant="body2" color="text.secondary">
            Versions are immutable. Publishing adds an unapproved version; a different operator
            must approve it before it can be activated.
          </Typography>
        </Box>
        <Button variant="contained" startIcon={<AddIcon />} onClick={openDialog}>
          Publish version
        </Button>
      </Box>

      <Alert severity="info" sx={{ mb: 2 }}>
        Criminal-history policy is free-text guidance reviewed by a person. It is never used to
        automatically reject an applicant.
      </Alert>

      {loading && criteria.length === 0 && (
        <Box display="flex" alignItems="center" gap={1} py={4}>
          <CircularProgress size={22} />
          <Typography>Loading screening criteria...</Typography>
        </Box>
      )}

      {!loading && loadError && criteria.length === 0 && (
        <Alert severity="error">{loadError}</Alert>
      )}

      {!loading && !loadError && criteria.length === 0 && (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="subtitle1">No screening criteria yet</Typography>
          <Typography variant="body2" color="text.secondary">
            Publish the first version to document how applicants will be evaluated for this rental.
          </Typography>
        </Paper>
      )}

      {criteria.length > 0 && (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Version</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Approval</TableCell>
                <TableCell align="right">Min credit score</TableCell>
                <TableCell align="right">Max rent-to-income</TableCell>
                <TableCell align="right">Max evictions</TableCell>
                <TableCell>Effective from</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {criteria.map((row) => (
                <TableRow key={row.id} hover>
                  <TableCell>v{row.version}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      label={row.isActive ? 'Active' : 'Inactive'}
                      color={row.isActive ? 'success' : 'default'}
                    />
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={row.approvedAt ? 'Approved' : 'Unapproved'}
                      color={row.approvedAt ? 'info' : 'warning'}
                    />
                  </TableCell>
                  <TableCell align="right">{row.minCreditScore ?? '—'}</TableCell>
                  <TableCell align="right">{row.maxRentToIncome ?? '—'}</TableCell>
                  <TableCell align="right">{row.maxEvictions ?? '—'}</TableCell>
                  <TableCell>{formatDateTime(row.effectiveFrom)}</TableCell>
                  <TableCell align="right">
                    {!row.isActive && !row.approvedAt && user?.id !== row.writtenById && (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={approvingId === row.id}
                        onClick={() => handleApprove(row)}
                      >
                        {approvingId === row.id ? 'Approving...' : 'Approve'}
                      </Button>
                    )}
                    {!row.isActive && !row.approvedAt && user?.id === row.writtenById && (
                      <Typography variant="caption" color="text.secondary">
                        Awaiting another operator
                      </Typography>
                    )}
                    {!row.isActive && row.approvedAt && (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={activatingId === row.id}
                        onClick={() => handleActivate(row)}
                      >
                        {activatingId === row.id ? 'Activating...' : 'Activate'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      <Dialog open={dialogOpen} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>Publish screening criteria version</DialogTitle>
        <DialogContent dividers>
          {formErrors.length > 0 && (
            <Alert severity="error" sx={{ mb: 2 }}>
              <Box component="ul" sx={{ m: 0, pl: 2 }}>
                {formErrors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </Box>
            </Alert>
          )}

          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField
              label="Version"
              type="number"
              required
              fullWidth
              value={form.version}
              onChange={(event) => updateField('version', event.target.value)}
            />
            <TextField
              label="Minimum credit score"
              type="number"
              fullWidth
              value={form.minCreditScore}
              onChange={(event) => updateField('minCreditScore', event.target.value)}
              helperText="Optional. Leave blank when credit is not part of the policy."
            />
            <TextField
              label="Max rent-to-income"
              type="number"
              fullWidth
              value={form.maxRentToIncome}
              onChange={(event) => updateField('maxRentToIncome', event.target.value)}
              helperText="Optional decimal ratio, for example 0.30 means rent at or below 30% of income."
            />
            <TextField
              label="Maximum evictions"
              type="number"
              fullWidth
              value={form.maxEvictions}
              onChange={(event) => updateField('maxEvictions', event.target.value)}
              helperText="Optional whole number."
            />
            <TextField
              label="Criminal history policy"
              fullWidth
              multiline
              minRows={3}
              value={form.criminalPolicy}
              onChange={(event) => updateField('criminalPolicy', event.target.value)}
              helperText="Free-text policy. It is reviewed by a person and never triggers automatic rejection."
            />
            <TextField
              label="Pet policy"
              fullWidth
              multiline
              minRows={2}
              value={form.petPolicy}
              onChange={(event) => updateField('petPolicy', event.target.value)}
            />
            <TextField
              label="Occupancy standard"
              fullWidth
              multiline
              minRows={2}
              value={form.occupancyStandard}
              onChange={(event) => updateField('occupancyStandard', event.target.value)}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog} disabled={publishing}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handlePublish} disabled={publishing}>
            {publishing ? 'Publishing...' : 'Publish'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ScreeningCriteriaPanel;
