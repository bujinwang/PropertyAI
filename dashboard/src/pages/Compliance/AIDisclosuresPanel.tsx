import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import complianceService from '../../services/complianceService';
import { useAuth } from '../../contexts/AuthContext';
import type {
  AIDisclosure,
  AIDisclosureWithRelations,
  ListDisclosuresParams,
} from '../../types/compliance';
import { formatDateTime, getErrorMessage, humanize, type ToastSeverity } from './utils';

interface AIDisclosuresPanelProps {
  showToast: (message: string, severity?: ToastSeverity) => void;
}

const AIDisclosuresPanel: React.FC<AIDisclosuresPanelProps> = ({ showToast }) => {
  const { user } = useAuth();
  const [disclosures, setDisclosures] = useState<AIDisclosureWithRelations[]>([]);
  const [pendingBanner, setPendingBanner] = useState<AIDisclosure[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null);

  const userId = user?.id;

  const reload = useCallback(async (): Promise<void> => {
    const params: ListDisclosuresParams = { limit: 100 };
    if (userId) params.shownToUserId = userId;

    const [page, banner] = await Promise.all([
      complianceService.listDisclosures(params),
      complianceService.getDisclosureBanner(),
    ]);
    setDisclosures(page.items);
    setPendingBanner(banner);
    setLoadError(null);
  }, [userId]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setLoading(true);
      try {
        const params: ListDisclosuresParams = { limit: 100 };
        if (userId) params.shownToUserId = userId;

        const [page, banner] = await Promise.all([
          complianceService.listDisclosures(params),
          complianceService.getDisclosureBanner(),
        ]);
        if (!cancelled) {
          setDisclosures(page.items);
          setPendingBanner(banner);
          setLoadError(null);
        }
      } catch (error) {
        if (!cancelled) {
          const message = getErrorMessage(error, 'Failed to load AI disclosures');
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
  }, [userId, showToast]);

  const handleAcknowledge = async (row: AIDisclosureWithRelations) => {
    setAcknowledgingId(row.id);
    try {
      await complianceService.acknowledgeDisclosure(row.id);
      showToast('AI disclosure acknowledged.', 'success');
      await reload();
    } catch (error) {
      showToast(getErrorMessage(error, 'Failed to acknowledge AI disclosure'), 'error');
    } finally {
      setAcknowledgingId(null);
    }
  };

  const pendingCount = pendingBanner.length;

  return (
    <Box>
      <Box mb={2}>
        <Typography variant="h6">AI disclosures</Typography>
        <Typography variant="body2" color="text.secondary">
          AI-generated output shown to you is recorded here. Acknowledgment confirms you saw the
          disclosure that accompanied it.
        </Typography>
      </Box>

      <Alert severity={pendingCount > 0 ? 'warning' : 'success'} sx={{ mb: 2 }}>
        {pendingCount > 0
          ? pendingCount +
            ' AI disclosure' +
            (pendingCount === 1 ? '' : 's') +
            ' pending your acknowledgment.'
          : 'No AI disclosures are pending acknowledgment.'}
      </Alert>

      {loading && disclosures.length === 0 && (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading AI disclosures...</Typography>
        </Box>
      )}

      {!loading && loadError && disclosures.length === 0 && (
        <Alert severity="error">{loadError}</Alert>
      )}

      {!loading && !loadError && disclosures.length === 0 && (
        <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
          <Typography variant="subtitle1">No AI disclosures</Typography>
          <Typography variant="body2" color="text.secondary">
            No AI-generated output has been recorded for your account yet.
          </Typography>
        </Paper>
      )}

      {disclosures.length > 0 && (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Output type</TableCell>
                <TableCell>Model</TableCell>
                <TableCell>Created</TableCell>
                <TableCell>Acknowledged</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {disclosures.map((row) => (
                <TableRow key={row.id} hover>
                  <TableCell>
                    <Typography variant="body2">{humanize(row.outputType)}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {row.outputEntityType}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2">{row.modelName}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {humanize(row.provider)}
                      {row.modelVersion ? ' · ' + row.modelVersion : ''}
                    </Typography>
                  </TableCell>
                  <TableCell>{formatDateTime(row.createdAt)}</TableCell>
                  <TableCell>
                    {row.acknowledgedAt ? (
                      formatDateTime(row.acknowledgedAt)
                    ) : (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={row.acknowledgmentRequired ? 'Required' : 'Not acknowledged'}
                        color={row.acknowledgmentRequired ? 'warning' : 'default'}
                      />
                    )}
                  </TableCell>
                  <TableCell align="right">
                    {!row.acknowledgedAt && (
                      <Button
                        size="small"
                        variant="outlined"
                        disabled={acknowledgingId === row.id}
                        onClick={() => handleAcknowledge(row)}
                      >
                        {acknowledgingId === row.id ? 'Acknowledging...' : 'Acknowledge'}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Box>
  );
};

export default AIDisclosuresPanel;
