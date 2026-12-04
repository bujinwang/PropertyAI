import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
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
import { PlayArrow as PlayArrowIcon } from '@mui/icons-material';
import complianceService from '../../services/complianceService';
import type {
  ComplianceScanWithRelations,
  FairHousingFlagWithRelations,
} from '../../types/compliance';
import {
  formatDateTime,
  getErrorMessage,
  parseScanIssues,
  type ToastSeverity,
} from './utils';

interface ScansAndFlagsPanelProps {
  rentalId: string;
  showToast: (message: string, severity?: ToastSeverity) => void;
}

/** The wire type omits createdAt even though the API serializes it. */
type ScanRow = ComplianceScanWithRelations & { createdAt?: string };

type ChipColor = 'default' | 'error' | 'warning' | 'success' | 'info';

const severityColor = (severity: string | undefined): ChipColor => {
  switch ((severity ?? '').toUpperCase()) {
    case 'HIGH':
      return 'error';
    case 'MEDIUM':
      return 'warning';
    case 'LOW':
      return 'info';
    default:
      return 'default';
  }
};

const scanStatusColor = (status: string): ChipColor => {
  switch (status) {
    case 'PASSED':
      return 'success';
    case 'FAILED':
      return 'error';
    case 'RUNNING':
      return 'info';
    default:
      return 'warning';
  }
};

const ScansAndFlagsPanel: React.FC<ScansAndFlagsPanelProps> = ({ rentalId, showToast }) => {
  const [scans, setScans] = useState<ScanRow[]>([]);
  const [flags, setFlags] = useState<FairHousingFlagWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<FairHousingFlagWithRelations | null>(null);
  const [resolveNote, setResolveNote] = useState('');
  const [resolving, setResolving] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const [scanRows, flagRows] = await Promise.all([
      complianceService.listComplianceScans(rentalId),
      complianceService.listFairHousingFlags(rentalId),
    ]);
    setScans(scanRows as ScanRow[]);
    setFlags(flagRows);
    setLoadError(null);
  }, [rentalId]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setLoading(true);
      try {
        const [scanRows, flagRows] = await Promise.all([
          complianceService.listComplianceScans(rentalId),
          complianceService.listFairHousingFlags(rentalId),
        ]);
        if (!cancelled) {
          setScans(scanRows as ScanRow[]);
          setFlags(flagRows);
          setLoadError(null);
        }
      } catch (error) {
        if (!cancelled) {
          const message = getErrorMessage(error, 'Failed to load scans and flags');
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

  const handleRunScan = async () => {
    setScanning(true);
    try {
      const scan = await complianceService.runComplianceScan({ rentalId });
      showToast(
        'Compliance scan finished: ' + scan.status + '.',
        scan.status === 'FAILED' ? 'warning' : 'success'
      );
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to run compliance scan'), 'error');
    } finally {
      setScanning(false);
    }
  };

  const openResolve = (flag: FairHousingFlagWithRelations) => {
    setResolveTarget(flag);
    setResolveNote('');
  };

  const closeResolve = () => {
    if (!resolving) setResolveTarget(null);
  };

  const handleResolve = async () => {
    if (!resolveTarget) return;
    setResolving(true);
    try {
      const note = resolveNote.trim();
      await complianceService.resolveFairHousingFlag(resolveTarget.id, note || undefined);
      showToast('Fair-housing flag resolved.', 'success');
      setResolveTarget(null);
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to resolve fair-housing flag'), 'error');
    } finally {
      setResolving(false);
    }
  };

  const latest = scans[0] ?? null;
  const issues = latest ? parseScanIssues(latest.issues) : [];

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={2}>
        <Box>
          <Typography variant="h6">Scans &amp; flags</Typography>
          <Typography variant="body2" color="text.secondary">
            Listing-copy scans check fair-housing and ADA rules and raise flags for review.
          </Typography>
        </Box>
        <Button
          variant="contained"
          startIcon={<PlayArrowIcon />}
          onClick={handleRunScan}
          disabled={scanning}
        >
          {scanning ? 'Running scan...' : 'Run scan'}
        </Button>
      </Box>

      {loading && scans.length === 0 && flags.length === 0 && (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading scans and flags...</Typography>
        </Box>
      )}

      {!loading && loadError && scans.length === 0 && flags.length === 0 && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {loadError}
        </Alert>
      )}

      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            Latest scan
          </Typography>

          {!latest ? (
            <Typography variant="body2" color="text.secondary">
              No scans have been run for this rental yet. Run a scan to check the listing copy.
            </Typography>
          ) : (
            <Box>
              <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap">
                <Chip
                  size="small"
                  label={latest.status}
                  color={scanStatusColor(latest.status)}
                />
                <Typography variant="body2" color="text.secondary">
                  Scanned {formatDateTime(latest.createdAt)}
                  {latest.scanType ? ' · ' + latest.scanType : ''}
                </Typography>
              </Stack>

              <Typography variant="subtitle2" sx={{ mt: 2 }}>
                Issues
              </Typography>
              {issues.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No issues found in the last scan.
                </Typography>
              ) : (
                <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
                  {issues.map((issue, index) => (
                    <Box
                      component="li"
                      key={(issue.code ?? 'issue') + '-' + index}
                      sx={{ mb: 1.5 }}
                    >
                      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap">
                        {issue.severity && (
                          <Chip
                            size="small"
                            label={issue.severity}
                            color={severityColor(issue.severity)}
                          />
                        )}
                        {issue.code && (
                          <Typography variant="subtitle2">{issue.code}</Typography>
                        )}
                        {issue.field && (
                          <Typography variant="caption" color="text.secondary">
                            field: {issue.field}
                          </Typography>
                        )}
                      </Stack>
                      {issue.rationale && (
                        <Typography variant="body2">{issue.rationale}</Typography>
                      )}
                      {issue.excerpt && (
                        <Typography variant="caption" color="text.secondary">
                          Matched: {issue.excerpt}
                        </Typography>
                      )}
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          )}
        </CardContent>
      </Card>

      <Typography variant="subtitle1" gutterBottom>
        Fair-housing flags
      </Typography>

      {!loading && flags.length === 0 ? (
        <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="text.secondary">
            No fair-housing flags for this rental.
          </Typography>
        </Paper>
      ) : (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Severity</TableCell>
                <TableCell>Description</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {flags.map((flag) => (
                <TableRow key={flag.id} hover>
                  <TableCell>
                    <Chip
                      size="small"
                      label={flag.severity}
                      color={severityColor(flag.severity)}
                    />
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2">{flag.description ?? '—'}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {flag.flagType}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      variant="outlined"
                      label={flag.status}
                      color={flag.status === 'RESOLVED' ? 'success' : 'default'}
                    />
                  </TableCell>
                  <TableCell align="right">
                    {flag.status !== 'RESOLVED' && (
                      <Button size="small" variant="outlined" onClick={() => openResolve(flag)}>
                        Resolve
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      <Dialog open={resolveTarget !== null} onClose={closeResolve} fullWidth maxWidth="sm">
        <DialogTitle>Resolve fair-housing flag</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {resolveTarget?.description ?? 'Record how this flag was remediated.'}
          </Typography>
          <TextField
            label="Resolution note"
            fullWidth
            multiline
            minRows={3}
            value={resolveNote}
            onChange={(event) => setResolveNote(event.target.value)}
            helperText="Stored with the flag's evidence for the audit trail."
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeResolve} disabled={resolving}>
            Cancel
          </Button>
          <Button variant="contained" onClick={handleResolve} disabled={resolving}>
            {resolving ? 'Resolving...' : 'Resolve flag'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ScansAndFlagsPanel;
