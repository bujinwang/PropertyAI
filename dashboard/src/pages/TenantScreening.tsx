import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ScreeningCasePanel from './Compliance/ScreeningCasePanel';
import { getErrorMessage, ToastSeverity } from './Compliance/utils';
import { getRentals, Rental } from '../services/rentalService';

interface ToastState {
  message: string;
  severity: ToastSeverity;
}

/**
 * Operator entry point for the screening workflow. Rentals are loaded once,
 * then the shared ScreeningCasePanel owns the queue, case file, decision form
 * and fair-housing report for the selected rental.
 */
const TenantScreening: React.FC = () => {
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalId, setRentalId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((message: string, severity: ToastSeverity = 'info') => {
    setToast({ message, severity });
  }, []);

  const loadRentals = useCallback(async () => {
    setLoading(true);
    try {
      const response = await getRentals();
      const list = Array.isArray(response.data) ? response.data : [];
      setRentals(list);
      setError(null);
      setRentalId((current) => current || list[0]?.id || '');
    } catch (loadError) {
      const message = getErrorMessage(loadError, 'Failed to load rentals');
      setError(message);
      showToast(message, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadRentals();
  }, [loadRentals]);

  return (
    <Box>
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={1} flexWrap="wrap" gap={2}>
        <Typography variant="h4">Tenant Screening</Typography>
        <Button
          variant="outlined"
          startIcon={<AddIcon />}
          component={Link}
          to="/tenant-screening/applications/new"
        >
          New Application
        </Button>
      </Box>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
        Review screening reports against the pinned criteria and record a decision. The worksheet is a
        decision aid: recording a decision here does not change the application status, which remains a
        separate operator action.
      </Typography>

      {error && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={loadRentals}>
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {loading ? (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading rentals...</Typography>
        </Box>
      ) : rentals.length === 0 ? (
        <Alert severity="info">
          No rentals are available to screen applicants for. Create a rental first.
        </Alert>
      ) : (
        <>
          <FormControl size="small" sx={{ minWidth: 360, mb: 3 }}>
            <InputLabel id="screening-rental-label">Rental property</InputLabel>
            <Select
              labelId="screening-rental-label"
              value={rentalId}
              label="Rental property"
              onChange={(event) => setRentalId(event.target.value)}
            >
              {rentals.map((rental) => (
                <MenuItem key={rental.id} value={rental.id}>
                  {rental.title} — {rental.address}, {rental.city}, {rental.state}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {rentalId && (
            <ScreeningCasePanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
        </>
      )}

      <Snackbar
        open={Boolean(toast)}
        autoHideDuration={6000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={toast?.severity || 'info'} onClose={() => setToast(null)} variant="filled">
          {toast?.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default TenantScreening;
