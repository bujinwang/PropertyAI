import { useEffect, useMemo, useState } from 'react';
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
  FormControl,
  InputLabel,
  LinearProgress,
  Link,
  MenuItem,
  Paper,
  Select,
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
import BlockIcon from '@mui/icons-material/Block';
import DownloadIcon from '@mui/icons-material/Download';
import LinkIcon from '@mui/icons-material/Link';
import PaymentIcon from '@mui/icons-material/Payment';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import RefreshIcon from '@mui/icons-material/Refresh';
import { getRentals, type Rental } from '../services/rentalService';
import {
  createRentCheckout,
  downloadRentLedgerCsv,
  generateRentCharges,
  getRentLedger,
  isRentChargePayable,
  isRentChargeWaivable,
  monthToDateRange,
  recordRentPayment,
  waiveRentCharge,
  type RentCharge,
  type RentChargeStatus,
  type RentLedger,
  type RentPaymentMethod,
} from '../services/rentService';

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const PAYMENT_METHODS: ReadonlyArray<{ value: RentPaymentMethod; label: string }> = [
  { value: 'CASH', label: 'Cash' },
  { value: 'CHECK', label: 'Check' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CARD', label: 'Card' },
  { value: 'OTHER', label: 'Other' },
];

type NoticeSeverity = 'success' | 'info' | 'warning' | 'error';

interface Notice {
  severity: NoticeSeverity;
  message: string;
}

type ChipColor = 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';

interface ErrorEnvelope {
  response?: { status?: number; data?: unknown };
  message?: unknown;
}

interface ErrorBody {
  error?: { message?: unknown };
  message?: unknown;
}

function errorMessage(error: unknown, fallback: string): string {
  const candidate = error as ErrorEnvelope | null;
  const body = candidate?.response?.data;

  if (body && typeof body === 'object') {
    const record = body as ErrorBody;
    if (record.error && typeof record.error === 'object') {
      if (typeof record.error.message === 'string' && record.error.message.trim() !== '') {
        return record.error.message;
      }
    }
    if (typeof record.message === 'string' && record.message.trim() !== '') {
      return record.message;
    }
  }

  const status = candidate?.response?.status;
  if (status === 403) return 'You do not have permission to manage rent collection.';
  if (status === 404) return 'The requested rent record could not be found.';
  if (status === 503) return 'Online rent payments are not configured.';

  return error instanceof Error && error.message.trim() !== '' ? error.message : fallback;
}

function currentMonth(): string {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
}

function formatMoney(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? currency.format(value) : '—';
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  // Due dates arrive as UTC midnight; formatting in local time would show the
  // previous day for anyone west of Greenwich.
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { timeZone: 'UTC' });
}

function formatPeriod(period: string): string {
  const [year, month] = period.split('-').map(Number);
  if (!year || !month) return period;
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, {
    month: 'short',
    year: 'numeric',
  });
}

function statusColor(status: RentChargeStatus): ChipColor {
  if (status === 'PAID') return 'success';
  if (status === 'PARTIAL') return 'info';
  if (status === 'OPEN') return 'warning';
  return 'default';
}

type RentReturnState = 'success' | 'cancelled' | null;

function readRentReturnState(): RentReturnState {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('rent');
  if (value === 'success' || value === 'cancelled') return value;
  return null;
}

function rentReturnNotice(state: RentReturnState): Notice | null {
  if (state === 'success') {
    return {
      severity: 'success',
      message:
        'Payment completed. The ledger is refreshing; the payment appears once the payment provider confirms it.',
    };
  }
  if (state === 'cancelled') {
    return { severity: 'info', message: 'Payment was cancelled. No charge was recorded.' };
  }
  return null;
}

function clearRentReturnQuery(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  params.delete('rent');
  params.delete('session_id');
  const query = params.toString();
  window.history.replaceState(
    null,
    '',
    window.location.pathname + (query ? '?' + query : '')
  );
}

function TotalCard({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h5" sx={{ mt: 0.5, fontWeight: 600, color: tone }}>
        {value}
      </Typography>
    </Paper>
  );
}

export default function RentCollectionPage() {
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalsLoading, setRentalsLoading] = useState(true);
  const [rentalsError, setRentalsError] = useState<string | null>(null);
  const [rentalId, setRentalId] = useState('');
  const [month, setMonth] = useState(currentMonth);

  const [ledger, setLedger] = useState<RentLedger | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const [paymentTarget, setPaymentTarget] = useState<RentCharge | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<RentPaymentMethod>('CASH');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const [waiveTarget, setWaiveTarget] = useState<RentCharge | null>(null);
  const [waiveReason, setWaiveReason] = useState('');
  const [waiveError, setWaiveError] = useState<string | null>(null);

  const monthRange = useMemo(() => monthToDateRange(month), [month]);

  useEffect(() => {
    let cancelled = false;

    getRentals()
      .then((response) => {
        if (cancelled) return;
        const next = response.data ?? [];
        setRentals(next);
        setRentalId((current) => current || next[0]?.id || '');
      })
      .catch((error) => {
        if (cancelled) return;
        setRentalsError(errorMessage(error, 'Failed to load rentals.'));
      })
      .finally(() => {
        if (!cancelled) setRentalsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const returnState = readRentReturnState();
    if (!returnState) return;

    setNotice(rentReturnNotice(returnState));
    clearRentReturnQuery();
    setReloadKey((key) => key + 1);
  }, []);

  useEffect(() => {
    if (rentalsLoading) return;

    if (!monthRange) {
      setLedger(null);
      setLedgerError('Choose a valid billing month to view the ledger.');
      return;
    }

    let cancelled = false;
    setLedgerLoading(true);
    setLedgerError(null);

    getRentLedger({ rentalId: rentalId || undefined, from: monthRange.from, to: monthRange.to })
      .then((data) => {
        if (!cancelled) setLedger(data);
      })
      .catch((error) => {
        if (cancelled) return;
        setLedger(null);
        setLedgerError(errorMessage(error, 'Failed to load the rent ledger.'));
      })
      .finally(() => {
        if (!cancelled) setLedgerLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rentalId, monthRange, reloadKey, rentalsLoading]);

  const refreshLedger = () => setReloadKey((key) => key + 1);

  const openPaymentDialog = (charge: RentCharge) => {
    setPaymentTarget(charge);
    setPaymentAmount(charge.outstanding.toFixed(2));
    setPaymentMethod('CASH');
    setPaymentNote('');
    setPaymentError(null);
  };

  const closePaymentDialog = () => {
    if (pendingAction === 'payment') return;
    setPaymentTarget(null);
    setPaymentError(null);
  };

  const openWaiveDialog = (charge: RentCharge) => {
    setWaiveTarget(charge);
    setWaiveReason('');
    setWaiveError(null);
  };

  const closeWaiveDialog = () => {
    if (pendingAction === 'waive') return;
    setWaiveTarget(null);
    setWaiveError(null);
  };

  const handleGenerate = async () => {
    if (!rentalId) {
      setNotice({ severity: 'warning', message: 'Select a rental before generating charges.' });
      return;
    }
    if (!monthRange) {
      setNotice({ severity: 'warning', message: 'Choose a valid billing month.' });
      return;
    }

    setPendingAction('generate');
    try {
      const result = await generateRentCharges({ period: month, rentalId });
      if (result.outcome === 'success') {
        const created = result.data.created;
        const skipped = result.data.skipped;
        setNotice({
          severity: 'success',
          message:
            'Generated ' +
            created +
            ' charge' +
            (created === 1 ? '' : 's') +
            ' for ' +
            month +
            (skipped > 0 ? '; ' + skipped + ' already existed.' : '.'),
        });
        refreshLedger();
      } else {
        setNotice({
          severity: result.outcome === 'unavailable' ? 'warning' : 'error',
          message: result.message,
        });
      }
    } catch (error) {
      setNotice({ severity: 'error', message: errorMessage(error, 'Failed to generate charges.') });
    } finally {
      setPendingAction(null);
    }
  };

  const handleCsv = async () => {
    if (!monthRange) {
      setNotice({ severity: 'warning', message: 'Choose a valid billing month.' });
      return;
    }

    setPendingAction('csv');
    try {
      const blob = await downloadRentLedgerCsv({
        rentalId: rentalId || undefined,
        from: monthRange.from,
        to: monthRange.to,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'rent-ledger-' + month + '.csv';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setNotice({ severity: 'success', message: 'Downloaded the rent ledger for ' + month + '.' });
    } catch (error) {
      setNotice({ severity: 'error', message: errorMessage(error, 'Failed to export the ledger.') });
    } finally {
      setPendingAction(null);
    }
  };

  const handleCheckout = async (charge: RentCharge) => {
    const actionKey = 'checkout:' + charge.id;
    setPendingAction(actionKey);
    try {
      const result = await createRentCheckout(charge.id);
      if (result.outcome === 'success') {
        setCheckoutUrl(result.data.url);
        window.open(result.data.url, '_blank', 'noopener,noreferrer');
        setNotice({
          severity: 'success',
          message:
            'Payment link created for ' +
            charge.tenantName +
            ' (' +
            formatMoney(result.data.amount) +
            ').',
        });
      } else {
        setNotice({
          severity: result.outcome === 'unavailable' ? 'warning' : 'error',
          message: result.message,
        });
      }
    } catch (error) {
      setNotice({ severity: 'error', message: errorMessage(error, 'Failed to create a payment link.') });
    } finally {
      setPendingAction(null);
    }
  };

  const handleRecordPayment = async () => {
    const target = paymentTarget;
    if (!target) return;

    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPaymentError('Enter a payment amount greater than zero.');
      return;
    }
    if (amount > target.outstanding + 0.005) {
      setPaymentError(
        'The amount cannot exceed the outstanding balance of ' + formatMoney(target.outstanding) + '.'
      );
      return;
    }

    setPendingAction('payment');
    setPaymentError(null);
    try {
      const result = await recordRentPayment(target.id, {
        amount,
        method: paymentMethod,
        note: paymentNote.trim() || undefined,
      });
      if (result.outcome === 'success') {
        setPaymentTarget(null);
        setNotice({
          severity: 'success',
          message:
            'Recorded ' + formatMoney(amount) + ' for ' + target.tenantName + ' (' + target.period + ').',
        });
        refreshLedger();
      } else {
        setPaymentError(result.message);
      }
    } catch (error) {
      setPaymentError(errorMessage(error, 'Failed to record the payment.'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleWaive = async () => {
    const target = waiveTarget;
    if (!target) return;

    const reason = waiveReason.trim();
    if (!reason) {
      setWaiveError('Enter a reason for waiving this charge.');
      return;
    }
    if (reason.length > 500) {
      setWaiveError('The reason must be 500 characters or fewer.');
      return;
    }

    setPendingAction('waive');
    setWaiveError(null);
    try {
      const result = await waiveRentCharge(target.id, reason);
      if (result.outcome === 'success') {
        setWaiveTarget(null);
        setNotice({
          severity: 'success',
          message: 'Waived ' + formatMoney(target.outstanding) + ' for ' + target.tenantName + '.',
        });
        refreshLedger();
      } else {
        setWaiveError(result.message);
      }
    } catch (error) {
      setWaiveError(errorMessage(error, 'Failed to waive the charge.'));
    } finally {
      setPendingAction(null);
    }
  };

  const totals = ledger?.totals;
  const busy = pendingAction !== null;

  return (
    <Box sx={{ p: { xs: 2, md: 3 } }}>
      <Box sx={{ mb: 3 }}>
        <Typography variant="h4" component="h1" sx={{ fontWeight: 600 }}>
          Rent Collection
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          Generate monthly rent charges, record payments, and export the ledger.
        </Typography>
      </Box>

      {rentalsLoading && <LinearProgress sx={{ mb: 2 }} />}
      {rentalsError && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setRentalsError(null)}>
          {rentalsError}
        </Alert>
      )}
      {!rentalsLoading && !rentalsError && rentals.length === 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          No rentals are available. Create a rental before generating rent charges.
        </Alert>
      )}
      {notice && (
        <Alert severity={notice.severity} sx={{ mb: 2 }} onClose={() => setNotice(null)}>
          {notice.message}
        </Alert>
      )}
      {checkoutUrl && (
        <Alert severity="info" sx={{ mb: 2 }} onClose={() => setCheckoutUrl(null)}>
          Payment link ready.{' '}
          <Link href={checkoutUrl} target="_blank" rel="noopener noreferrer" underline="hover">
            Open payment page
          </Link>
        </Alert>
      )}
      {ledgerError && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setLedgerError(null)}>
          {ledgerError}
        </Alert>
      )}

      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Stack
          direction={{ xs: 'column', md: 'row' }}
          spacing={2}
          alignItems={{ md: 'flex-end' }}
          flexWrap="wrap"
          useFlexGap
        >
          <FormControl sx={{ minWidth: 280 }} size="small" disabled={rentalsLoading}>
            <InputLabel id="rent-rental-label">Rental</InputLabel>
            <Select
              labelId="rent-rental-label"
              label="Rental"
              value={rentalId}
              onChange={(event) => setRentalId(event.target.value)}
            >
              <MenuItem value="">
                <em>All rentals</em>
              </MenuItem>
              {rentals.map((rental) => (
                <MenuItem key={rental.id} value={rental.id}>
                  {rental.title}
                  {rental.unitNumber ? ' · Unit ' + rental.unitNumber : ''}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <TextField
            label="Billing month"
            type="month"
            size="small"
            value={month}
            onChange={(event) => setMonth(event.target.value)}
            InputLabelProps={{ shrink: true }}
            sx={{ minWidth: 200 }}
          />

          <Button
            variant="contained"
            startIcon={<PlaylistAddIcon />}
            onClick={handleGenerate}
            disabled={!rentalId || !monthRange || busy || rentalsLoading}
          >
            {pendingAction === 'generate' ? 'Generating…' : 'Generate charges'}
          </Button>

          <Button
            variant="outlined"
            startIcon={<DownloadIcon />}
            onClick={handleCsv}
            disabled={!monthRange || busy}
          >
            {pendingAction === 'csv' ? 'Exporting…' : 'Download CSV'}
          </Button>

          <Button
            variant="text"
            startIcon={<RefreshIcon />}
            onClick={refreshLedger}
            disabled={busy || ledgerLoading}
          >
            Refresh
          </Button>
        </Stack>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
          Generate creates one charge per active lease for the selected rental. Leave the rental on
          All rentals to review the portfolio ledger.
        </Typography>
      </Paper>

      {ledgerLoading && (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
          <CircularProgress />
        </Box>
      )}

      {!ledgerLoading && ledger && totals && (
        <>
          <Box
            sx={{
              display: 'grid',
              gap: 2,
              mb: 3,
              gridTemplateColumns: {
                xs: '1fr',
                sm: 'repeat(2, minmax(0, 1fr))',
                md: 'repeat(4, minmax(0, 1fr))',
              },
            }}
          >
            <TotalCard label="Charges" value={String(totals.count)} />
            <TotalCard label="Amount due" value={formatMoney(totals.amountDue)} />
            <TotalCard label="Amount paid" value={formatMoney(totals.amountPaid)} />
            <TotalCard
              label="Outstanding"
              value={formatMoney(totals.outstanding)}
              tone={totals.outstanding > 0.005 ? 'warning.main' : 'success.main'}
            />
          </Box>

          {ledger.charges.length === 0 ? (
            <Paper variant="outlined" sx={{ p: 6, textAlign: 'center' }}>
              <Typography variant="h6">No rent charges for this period</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                {rentalId
                  ? 'Generate charges for the selected rental to start the ledger.'
                  : 'Select a rental and generate charges to start the ledger.'}
              </Typography>
            </Paper>
          ) : (
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" sx={{ minWidth: 1000 }}>
                <TableHead>
                  <TableRow>
                    <TableCell>Period</TableCell>
                    <TableCell>Tenant</TableCell>
                    <TableCell>Unit</TableCell>
                    <TableCell>Due</TableCell>
                    <TableCell align="right">Amount due</TableCell>
                    <TableCell align="right">Paid</TableCell>
                    <TableCell align="right">Outstanding</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {ledger.charges.map((charge) => {
                    const payable = isRentChargePayable(charge);
                    const waivable = isRentChargeWaivable(charge);
                    const checkoutKey = 'checkout:' + charge.id;
                    return (
                      <TableRow key={charge.id} hover>
                        <TableCell>{formatPeriod(charge.period)}</TableCell>
                        <TableCell>
                          <Typography variant="body2">{charge.tenantName}</Typography>
                          <Typography variant="caption" color="text.secondary">
                            {charge.rentalTitle}
                          </Typography>
                        </TableCell>
                        <TableCell>{charge.unitNumber || '—'}</TableCell>
                        <TableCell>{formatDate(charge.dueDate)}</TableCell>
                        <TableCell align="right">{formatMoney(charge.amountDue)}</TableCell>
                        <TableCell align="right">{formatMoney(charge.amountPaid)}</TableCell>
                        <TableCell align="right">{formatMoney(charge.outstanding)}</TableCell>
                        <TableCell>
                          <Stack spacing={0.5} alignItems="flex-start">
                            <Chip
                              size="small"
                              label={charge.status}
                              color={statusColor(charge.status)}
                            />
                            {charge.waivedReason && (
                              <Typography variant="caption" color="text.secondary">
                                {charge.waivedReason}
                              </Typography>
                            )}
                          </Stack>
                        </TableCell>
                        <TableCell align="right">
                          <Stack
                            direction="row"
                            spacing={0.5}
                            justifyContent="flex-end"
                            flexWrap="wrap"
                            useFlexGap
                          >
                            <Button
                              size="small"
                              startIcon={<PaymentIcon />}
                              onClick={() => openPaymentDialog(charge)}
                              disabled={!payable || busy}
                            >
                              Record
                            </Button>
                            <Button
                              size="small"
                              startIcon={<LinkIcon />}
                              onClick={() => handleCheckout(charge)}
                              disabled={!payable || busy}
                            >
                              {pendingAction === checkoutKey ? 'Creating…' : 'Payment link'}
                            </Button>
                            <Button
                              size="small"
                              color="warning"
                              startIcon={<BlockIcon />}
                              onClick={() => openWaiveDialog(charge)}
                              disabled={!waivable || busy}
                            >
                              Waive
                            </Button>
                          </Stack>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </>
      )}

      <Dialog open={paymentTarget !== null} onClose={closePaymentDialog} fullWidth maxWidth="sm">
        <DialogTitle>Record rent payment</DialogTitle>
        <DialogContent>
          {paymentTarget && (
            <Stack spacing={2} sx={{ pt: 1 }}>
              <Typography variant="body2" color="text.secondary">
                {paymentTarget.tenantName} · {formatPeriod(paymentTarget.period)} · Outstanding{' '}
                {formatMoney(paymentTarget.outstanding)}
              </Typography>
              <TextField
                label="Amount"
                type="number"
                value={paymentAmount}
                onChange={(event) => setPaymentAmount(event.target.value)}
                inputProps={{ min: 0, step: '0.01' }}
                autoFocus
                fullWidth
              />
              <FormControl fullWidth>
                <InputLabel id="rent-payment-method-label">Method</InputLabel>
                <Select
                  labelId="rent-payment-method-label"
                  label="Method"
                  value={paymentMethod}
                  onChange={(event) =>
                    setPaymentMethod(event.target.value as RentPaymentMethod)
                  }
                >
                  {PAYMENT_METHODS.map((method) => (
                    <MenuItem key={method.value} value={method.value}>
                      {method.label}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <TextField
                label="Note (optional)"
                value={paymentNote}
                onChange={(event) => setPaymentNote(event.target.value)}
                multiline
                minRows={2}
                inputProps={{ maxLength: 500 }}
                fullWidth
              />
              {paymentError && <Alert severity="error">{paymentError}</Alert>}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closePaymentDialog} disabled={pendingAction === 'payment'}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleRecordPayment}
            disabled={pendingAction === 'payment'}
          >
            {pendingAction === 'payment' ? 'Recording…' : 'Record payment'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={waiveTarget !== null} onClose={closeWaiveDialog} fullWidth maxWidth="sm">
        <DialogTitle>Waive rent charge</DialogTitle>
        <DialogContent>
          {waiveTarget && (
            <Stack spacing={2} sx={{ pt: 1 }}>
              <Typography variant="body2" color="text.secondary">
                {waiveTarget.tenantName} · {formatPeriod(waiveTarget.period)} · Outstanding{' '}
                {formatMoney(waiveTarget.outstanding)}
              </Typography>
              <TextField
                label="Reason"
                value={waiveReason}
                onChange={(event) => setWaiveReason(event.target.value)}
                multiline
                minRows={3}
                inputProps={{ maxLength: 500 }}
                helperText="The reason is recorded on the charge and in the audit trail."
                autoFocus
                fullWidth
              />
              {waiveError && <Alert severity="error">{waiveError}</Alert>}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeWaiveDialog} disabled={pendingAction === 'waive'}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color="warning"
            onClick={handleWaive}
            disabled={pendingAction === 'waive'}
          >
            {pendingAction === 'waive' ? 'Waiving…' : 'Waive charge'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
