import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import type { SnackbarCloseReason } from '@mui/material/Snackbar';
import { getRentals, type Rental } from '../../services/rentalService';
import ScreeningCasePanel from './ScreeningCasePanel';
import ScreeningCriteriaPanel from './ScreeningCriteriaPanel';
import ScansAndFlagsPanel from './ScansAndFlagsPanel';
import AIDisclosuresPanel from './AIDisclosuresPanel';
import GroundedListingPanel from './GroundedListingPanel';
import MarketAnalysisPanel from './MarketAnalysisPanel';
import StagingPanel from './StagingPanel';
import PhotoToListingPanel from './PhotoToListingPanel';
import { getErrorMessage, type ToastSeverity } from './utils';

interface ToastState {
  open: boolean;
  message: string;
  severity: ToastSeverity;
}

const rentalLabel = (rental: Rental): string => {
  const location = [rental.address, rental.city, rental.state].filter(Boolean).join(', ');
  if (rental.title && location) return rental.title + ' — ' + location;
  return rental.title || location || rental.id;
};

const CompliancePage: React.FC = () => {
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalsLoading, setRentalsLoading] = useState(true);
  const [rentalsError, setRentalsError] = useState<string | null>(null);
  const [rentalId, setRentalId] = useState('');
  const [tab, setTab] = useState(0);
  const [toast, setToast] = useState<ToastState>({
    open: false,
    message: '',
    severity: 'info',
  });

  const selectedRental = rentals.find((item) => item.id === rentalId);

  const showToast = useCallback((message: string, severity: ToastSeverity = 'info') => {
    setToast({ open: true, message, severity });
  }, []);

  const closeToast = (_event?: React.SyntheticEvent | Event, reason?: SnackbarCloseReason) => {
    if (reason === 'clickaway') return;
    setToast((current) => ({ ...current, open: false }));
  };

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setRentalsLoading(true);
      try {
        const response = await getRentals();
        if (!cancelled) {
          const list = response.data ?? [];
          setRentals(list);
          setRentalsError(null);
          setRentalId((current) => current || (list[0]?.id ?? ''));
        }
      } catch (error) {
        if (!cancelled) {
          const message = getErrorMessage(error, 'Failed to load rentals');
          setRentalsError(message);
          showToast(message, 'error');
        }
      } finally {
        if (!cancelled) setRentalsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  return (
    <Box>
      <Typography variant="h4" gutterBottom>
        Compliance
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
        Screening decisions and fair-housing reports, screening criteria, listing-copy scans, AI disclosure
        acknowledgments, grounded listing copy, the market analysis computed from your own listings and signed
        leases, virtual staging that keeps its disclosure label attached to every rendered image, and photo-fact
        extraction where you approve each fact read from a photo before it reaches the rental record.
      </Typography>

      {rentalsError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {rentalsError}
        </Alert>
      )}

      {rentalsLoading ? (
        <Box display="flex" alignItems="center" gap={1} py={3}>
          <CircularProgress size={22} />
          <Typography>Loading rentals...</Typography>
        </Box>
      ) : rentals.length === 0 ? (
        <Alert severity="info">
          No rentals are available to configure compliance for. Create a rental first.
        </Alert>
      ) : (
        <>
          <FormControl size="small" sx={{ minWidth: 360, mb: 3 }}>
            <InputLabel id="compliance-rental-label">Rental</InputLabel>
            <Select
              labelId="compliance-rental-label"
              label="Rental"
              value={rentalId}
              onChange={(event) => setRentalId(event.target.value)}
            >
              {rentals.map((rental) => (
                <MenuItem key={rental.id} value={rental.id}>
                  {rentalLabel(rental)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
            <Tabs value={tab} onChange={(_event, value: number) => setTab(value)}>
              <Tab label="Screening decisions" />
              <Tab label="Screening criteria" />
              <Tab label="Scans & flags" />
              <Tab label="AI disclosures" />
              <Tab label="Listing copy" />
              <Tab label="Market analysis" />
              <Tab label="Virtual staging" />
              <Tab label="Photo facts" />
            </Tabs>
          </Box>

          {tab === 0 && (
            <ScreeningCasePanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
          {tab === 1 && (
            <ScreeningCriteriaPanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
          {tab === 2 && (
            <ScansAndFlagsPanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
          {tab === 3 && <AIDisclosuresPanel showToast={showToast} />}
          {tab === 4 && (
            <GroundedListingPanel
              key={rentalId}
              rentalId={rentalId}
              rental={selectedRental}
              showToast={showToast}
            />
          )}
          {tab === 5 && (
            <MarketAnalysisPanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
          {tab === 6 && (
            <StagingPanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
          {tab === 7 && (
            <PhotoToListingPanel key={rentalId} rentalId={rentalId} showToast={showToast} />
          )}
        </>
      )}

      <Snackbar
        open={toast.open}
        autoHideDuration={6000}
        onClose={closeToast}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={closeToast} severity={toast.severity} variant="filled" sx={{ width: '100%' }}>
          {toast.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default CompliancePage;
