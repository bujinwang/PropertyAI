import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  List,
  ListItemButton,
  ListItemText,
  Paper,
  Radio,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {
  dispatchVendor,
  getTriage,
  listMaintenanceRequests,
  runTriage,
  type MaintenanceSummary,
  type Triage,
  type TriageFailure,
  type TriageSeverity,
  type VendorCandidate,
} from '../services/maintenanceTriageService';

const SEVERITY_COLOR: Record<TriageSeverity, 'error' | 'warning' | 'info' | 'success'> = {
  EMERGENCY: 'error',
  URGENT: 'warning',
  ROUTINE: 'info',
  LOW: 'success',
};

const STATUS_COLOR: Record<string, 'default' | 'warning' | 'info' | 'success'> = {
  OPEN: 'warning',
  IN_PROGRESS: 'info',
  ON_HOLD: 'default',
  COMPLETED: 'success',
  CANCELLED: 'default',
};

function formatWhen(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function failureText(failure: TriageFailure): string {
  return failure.message;
}

const MaintenancePage: React.FC = () => {
  const [requests, setRequests] = useState<MaintenanceSummary[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [triage, setTriage] = useState<Triage | null>(null);
  const [triageLoading, setTriageLoading] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [notTriaged, setNotTriaged] = useState(false);
  const [selectedVendorId, setSelectedVendorId] = useState<string | null>(null);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchResult, setDispatchResult] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    const result = await listMaintenanceRequests();
    if (result.kind === 'success') {
      setRequests(result.requests);
      setSelectedId((current) => current ?? result.requests[0]?.id ?? null);
    } else {
      setListError(failureText(result));
    }
    setListLoading(false);
  }, []);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const loadTriage = useCallback(async (maintenanceRequestId: string) => {
    setTriageLoading(true);
    setTriageError(null);
    setNotTriaged(false);
    setDispatchResult(null);
    setActionError(null);
    const result = await getTriage(maintenanceRequestId);
    if (result.kind === 'success') {
      setTriage(result.triage);
      setSelectedVendorId(result.triage.recommendedVendorId ?? result.triage.vendorCandidates[0]?.vendorId ?? null);
    } else if (result.kind === 'notTriaged') {
      setTriage(null);
      setNotTriaged(true);
    } else {
      setTriage(null);
      setTriageError(failureText(result));
    }
    setTriageLoading(false);
  }, []);

  useEffect(() => {
    if (selectedId) void loadTriage(selectedId);
  }, [selectedId, loadTriage]);

  const selectedRequest = useMemo(
    () => requests.find((request) => request.id === selectedId) ?? null,
    [requests, selectedId]
  );

  const handleRunTriage = async () => {
    if (!selectedId) return;
    setTriageLoading(true);
    setTriageError(null);
    setActionError(null);
    const result = await runTriage(selectedId);
    if (result.kind === 'success') {
      setTriage(result.triage);
      setNotTriaged(false);
      setSelectedVendorId(result.triage.recommendedVendorId ?? result.triage.vendorCandidates[0]?.vendorId ?? null);
    } else {
      setActionError(failureText(result));
    }
    setTriageLoading(false);
  };

  const handleDispatch = async () => {
    if (!selectedId) return;
    setDispatching(true);
    setActionError(null);
    const result = await dispatchVendor(selectedId, selectedVendorId ?? undefined);
    if (result.kind === 'success') {
      setDispatchResult(
        'Work order ' + result.dispatch.workOrderId + ' created for ' + result.dispatch.vendorName + '.'
      );
      setDispatchOpen(false);
    } else {
      setActionError(failureText(result));
      setDispatchOpen(false);
    }
    setDispatching(false);
  };

  const chosenVendor: VendorCandidate | null =
    triage?.vendorCandidates.find((candidate) => candidate.vendorId === selectedVendorId) ?? null;

  return (
    <Box>
      <Typography variant="h4" gutterBottom>
        Maintenance triage
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 3, maxWidth: 880 }}>
        Severity, response target and vendor ranking are computed from the request text and your own
        vendor roster. Nothing is dispatched until you confirm, and every triage and dispatch is
        written to the audit trail.
      </Typography>

      {listError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {listError}
        </Alert>
      )}

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} alignItems="flex-start">
        <Paper variant="outlined" sx={{ width: { xs: '100%', md: 340 }, flexShrink: 0 }}>
          <Box sx={{ px: 2, py: 1.5 }}>
            <Typography variant="subtitle1" fontWeight={600}>
              Requests
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {requests.length} visible to you
            </Typography>
          </Box>
          <Divider />
          {listLoading ? (
            <Box sx={{ p: 3, textAlign: 'center' }}>
              <CircularProgress size={24} />
            </Box>
          ) : requests.length === 0 ? (
            <Box sx={{ p: 2 }}>
              <Typography variant="body2" color="text.secondary">
                No maintenance requests yet.
              </Typography>
            </Box>
          ) : (
            <List dense sx={{ maxHeight: 560, overflow: 'auto' }}>
              {requests.map((request) => (
                <ListItemButton
                  key={request.id}
                  selected={request.id === selectedId}
                  onClick={() => setSelectedId(request.id)}
                  alignItems="flex-start"
                >
                  <ListItemText
                    primary={request.title}
                    secondary={
                      <Stack direction="row" spacing={0.5} sx={{ mt: 0.75, flexWrap: 'wrap' }}>
                        <Chip size="small" label={request.status} color={STATUS_COLOR[request.status] ?? 'default'} />
                        <Chip size="small" variant="outlined" label={request.priority} />
                        {request.Rental?.title && (
                          <Typography variant="caption" color="text.secondary">
                            {request.Rental.title}
                          </Typography>
                        )}
                      </Stack>
                    }
                    primaryTypographyProps={{ fontWeight: request.id === selectedId ? 600 : 400 }}
                    secondaryTypographyProps={{ component: 'div' }}
                  />
                </ListItemButton>
              ))}
            </List>
          )}
        </Paper>

        <Box sx={{ flex: 1, minWidth: 0, width: '100%' }}>
          {!selectedRequest ? (
            <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
              <Typography color="text.secondary">Select a maintenance request to triage it.</Typography>
            </Paper>
          ) : (
            <Stack spacing={2}>
              <Paper variant="outlined" sx={{ p: 2.5 }}>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={2}>
                  <Box>
                    <Typography variant="h6">{selectedRequest.title}</Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                      {selectedRequest.description}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                      Opened {formatWhen(selectedRequest.createdAt)}
                    </Typography>
                  </Box>
                  <Button variant="contained" onClick={handleRunTriage} disabled={triageLoading}>
                    {triage ? 'Re-run triage' : 'Run triage'}
                  </Button>
                </Stack>
              </Paper>

              {actionError && <Alert severity="error">{actionError}</Alert>}
              {dispatchResult && <Alert severity="success">{dispatchResult}</Alert>}

              {triageLoading ? (
                <Paper variant="outlined" sx={{ p: 5, textAlign: 'center' }}>
                  <CircularProgress size={28} />
                </Paper>
              ) : triageError ? (
                <Alert severity="error">{triageError}</Alert>
              ) : notTriaged || !triage ? (
                <Paper variant="outlined" sx={{ p: 4 }}>
                  <Typography variant="subtitle1" gutterBottom>
                    This request has not been triaged yet.
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    Run triage to classify severity and rank vendors from your roster. The classification
                    is rule-based and does not call a model.
                  </Typography>
                </Paper>
              ) : (
                <>
                  {triage.stale && (
                    <Alert severity="warning">
                      This request changed after the last triage. Re-run triage before dispatching so the
                      evidence matches the current text.
                    </Alert>
                  )}

                  <Paper variant="outlined" sx={{ p: 2.5 }}>
                    <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', mb: 1.5 }}>
                      <Chip label={triage.severity} color={SEVERITY_COLOR[triage.severity]} />
                      <Chip label={triage.category} variant="outlined" />
                      <Chip label={'Priority: ' + triage.recommendedPriority} variant="outlined" />
                      <Chip
                        label={'Respond within ' + triage.responseTargetHours + 'h'}
                        variant="outlined"
                        color={triage.severity === 'EMERGENCY' ? 'error' : 'default'}
                      />
                      <Chip label={'Rules v' + triage.version} size="small" variant="outlined" />
                    </Stack>

                    {triage.severity === 'EMERGENCY' && (
                      <Alert severity="error" icon={<WarningAmberIcon />} sx={{ mb: 1.5 }}>
                        Emergency signal detected. Contact the resident and dispatch immediately; do not
                        wait for the normal queue.
                      </Alert>
                    )}

                    <Typography variant="body1">{triage.summary}</Typography>

                    <Typography variant="subtitle2" sx={{ mt: 2 }} gutterBottom>
                      Why this result
                    </Typography>
                    {triage.signals.length === 0 ? (
                      <Typography variant="body2" color="text.secondary">
                        No safety or urgency keyword matched. The request is treated as routine.
                      </Typography>
                    ) : (
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell>Rule</TableCell>
                            <TableCell>Severity</TableCell>
                            <TableCell>Where</TableCell>
                            <TableCell>Matched text</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {triage.signals.map((signal) => (
                            <TableRow key={signal.ruleId}>
                              <TableCell>
                                <Typography variant="body2" fontWeight={600}>
                                  {signal.label}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {signal.ruleId}
                                </Typography>
                              </TableCell>
                              <TableCell>
                                <Chip size="small" label={signal.severity} color={SEVERITY_COLOR[signal.severity]} />
                              </TableCell>
                              <TableCell>{signal.field}</TableCell>
                              <TableCell>
                                <Typography variant="body2" fontStyle="italic">
                                  “{signal.excerpt}”
                                </Typography>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </Paper>

                  <Paper variant="outlined" sx={{ p: 2.5 }}>
                    <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                      Vendor recommendations
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                      Ranked from your roster only. Specialty, service area, rating, current workload and
                      rate are shown so you can disagree with the order.
                    </Typography>
                    {triage.vendorCandidates.length === 0 ? (
                      <Alert severity="warning">
                        No available vendor covers this trade. Add or enable a vendor before dispatching.
                      </Alert>
                    ) : (
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell padding="checkbox" />
                            <TableCell>Vendor</TableCell>
                            <TableCell align="right">Fit</TableCell>
                            <TableCell>Why</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {triage.vendorCandidates.map((candidate) => (
                            <TableRow key={candidate.vendorId} hover>
                              <TableCell padding="checkbox">
                                <Radio
                                  checked={selectedVendorId === candidate.vendorId}
                                  onChange={() => setSelectedVendorId(candidate.vendorId)}
                                  inputProps={{ 'aria-label': 'Choose ' + candidate.name }}
                                />
                              </TableCell>
                              <TableCell>
                                <Typography variant="body2" fontWeight={600}>
                                  {candidate.name}
                                </Typography>
                                <Typography variant="caption" color="text.secondary" display="block">
                                  {candidate.specialty}
                                  {candidate.hourlyRate !== null ? ' · $' + candidate.hourlyRate + '/h' : ''}
                                </Typography>
                                {candidate.vendorId === triage.recommendedVendorId && (
                                  <Chip size="small" label="Recommended" color="primary" sx={{ mt: 0.5 }} />
                                )}
                              </TableCell>
                              <TableCell align="right">{Math.round(candidate.score * 100)}%</TableCell>
                              <TableCell>
                                <Typography variant="body2" color="text.secondary">
                                  {candidate.reasons.join(' · ')}
                                </Typography>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}

                    <Stack direction="row" spacing={1} sx={{ mt: 2 }} alignItems="center">
                      <Button
                        variant="contained"
                        disabled={!selectedVendorId || Boolean(dispatchResult)}
                        onClick={() => setDispatchOpen(true)}
                      >
                        Dispatch selected vendor
                      </Button>
                      <Typography variant="caption" color="text.secondary">
                        Creates one work order and one vendor assignment. This cannot be undone from this
                        page.
                      </Typography>
                    </Stack>
                  </Paper>
                </>
              )}
            </Stack>
          )}
        </Box>
      </Stack>

      <Dialog open={dispatchOpen} onClose={() => !dispatching && setDispatchOpen(false)}>
        <DialogTitle>Dispatch {chosenVendor?.name ?? 'vendor'}?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This creates a work order for “{selectedRequest?.title}” and assigns it to{' '}
            {chosenVendor?.name ?? 'the selected vendor'}. The resident is not notified automatically yet.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDispatchOpen(false)} disabled={dispatching}>
            Cancel
          </Button>
          <Button onClick={handleDispatch} variant="contained" disabled={dispatching}>
            {dispatching ? 'Dispatching…' : 'Dispatch'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default MaintenancePage;
