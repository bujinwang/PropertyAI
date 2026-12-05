import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  declinePublicEnvelope,
  signPublicEnvelope,
  viewPublicEnvelope,
  type PublicEnvelope,
} from '../services/esignService';

/**
 * Public lease signing page (/sign/:token).
 *
 * This route sits outside ProtectedRoute and the dashboard Layout: the token is
 * the credential, and a tenant should not need an account to read or sign the
 * record they were sent. The token is used from the URL and never stored.
 */

const formatMoney = (value: number): string =>
  Number.isFinite(value) ? '$' + value.toFixed(2) : 'Unknown';

const formatDate = (value?: string | null): string => {
  if (!value) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
};

const statusLabel = (status: PublicEnvelope['status']): string => {
  switch (status) {
    case 'SENT':
      return 'Awaiting signatures';
    case 'COMPLETED':
      return 'Signed';
    case 'DECLINED':
      return 'Declined';
    case 'VOIDED':
      return 'Voided';
    case 'EXPIRED':
      return 'Expired';
    default:
      return status;
  }
};

const statusColor = (
  status: PublicEnvelope['status']
): 'default' | 'success' | 'warning' | 'error' => {
  if (status === 'COMPLETED') return 'success';
  if (status === 'SENT') return 'warning';
  if (status === 'DECLINED' || status === 'EXPIRED' || status === 'VOIDED') return 'error';
  return 'default';
};

export default function PublicSignPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [loading, setLoading] = useState(true);
  const [envelope, setEnvelope] = useState<PublicEnvelope | null>(null);
  const [loadMessage, setLoadMessage] = useState<string | null>(null);
  const [typedName, setTypedName] = useState('');
  const [consent, setConsent] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signMessage, setSignMessage] = useState<string | null>(null);
  const [signError, setSignError] = useState<string | null>(null);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');

  useEffect(() => {
    let active = true;
    if (!token) {
      setLoading(false);
      setLoadMessage('This signing link is missing its token.');
      return () => {
        active = false;
      };
    }
    void viewPublicEnvelope(token).then((result) => {
      if (!active) return;
      setLoading(false);
      if (result.kind === 'success') {
        setEnvelope(result.envelope);
        return;
      }
      setLoadMessage(result.message);
    });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSign = async () => {
    setSigning(true);
    setSignError(null);
    setSignMessage(null);
    const result = await signPublicEnvelope(token, { typedName, consent });
    setSigning(false);
    if (result.kind === 'success') {
      setEnvelope(result.envelope);
      setConsent(false);
      setSignMessage('Your signature has been recorded.');
      return;
    }
    if (result.kind === 'invalid' || result.kind === 'conflict' || result.kind === 'unsignable') {
      setSignError(result.message);
      return;
    }
    setSignError(result.message);
  };

  const handleDecline = async () => {
    setSigning(true);
    setSignError(null);
    const result = await declinePublicEnvelope(token, declineReason);
    setSigning(false);
    setDeclineOpen(false);
    if (result.kind === 'success') {
      setEnvelope(result.envelope);
      setSignMessage('You declined this document.');
      return;
    }
    setSignError(result.message);
  };

  if (loading) {
    return (
      <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <Stack spacing={2} alignItems="center">
          <CircularProgress />
          <Typography color="text.secondary">Loading your document…</Typography>
        </Stack>
      </Box>
    );
  }

  if (!envelope) {
    return (
      <Container maxWidth="sm" sx={{ py: 8 }}>
        <Paper sx={{ p: 4 }}>
          <Typography variant="h5" gutterBottom>
            This link cannot be opened
          </Typography>
          <Alert severity="error" sx={{ mt: 1 }}>
            {loadMessage ?? 'This signing link is not valid.'}
          </Alert>
        </Paper>
      </Container>
    );
  }

  const alreadySigned =
    envelope.signer.status === 'SIGNED' || envelope.status === 'COMPLETED';
  const alreadyDeclined = envelope.signer.status === 'DECLINED';
  const signable =
    envelope.status === 'SENT' && !alreadySigned && !alreadyDeclined;
  const canSubmit = signable && consent && typedName.trim().length > 0 && !signing;

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'grey.50', py: { xs: 3, md: 6 } }}>
      <Container maxWidth="md">
        <Stack spacing={3}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            justifyContent="space-between"
            alignItems={{ xs: 'flex-start', sm: 'center' }}
            spacing={1}
          >
            <Box>
              <Typography variant="h4" component="h1">
                Review your lease
              </Typography>
              <Typography color="text.secondary">
                Sent to {envelope.signer.name}
              </Typography>
            </Box>
            <Chip
              label={statusLabel(envelope.status)}
              color={statusColor(envelope.status)}
            />
          </Stack>

          <Paper sx={{ p: { xs: 2, md: 3 } }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3}>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Monthly rent
                </Typography>
                <Typography variant="h6">{formatMoney(envelope.lease.rentAmount)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Security deposit
                </Typography>
                <Typography variant="h6">
                  {formatMoney(envelope.lease.securityDeposit)}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Lease term
                </Typography>
                <Typography variant="h6">
                  {formatDate(envelope.lease.startDate)} – {formatDate(envelope.lease.endDate)}
                </Typography>
              </Box>
            </Stack>
          </Paper>

          <Paper sx={{ p: { xs: 2, md: 3 } }}>
            <Typography variant="h6" gutterBottom>
              Document
            </Typography>
            <Box
              component="pre"
              sx={{
                m: 0,
                p: 2,
                bgcolor: 'grey.100',
                borderRadius: 1,
                fontFamily: 'monospace',
                fontSize: 13,
                lineHeight: 1.6,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                maxHeight: 420,
                overflowY: 'auto',
              }}
            >
              {envelope.content}
            </Box>
            <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
              Document version {envelope.contentVersion}. This text is a record of the terms
              already stored for the lease; signing it does not add or change a term.
            </Typography>
          </Paper>

          <Paper sx={{ p: { xs: 2, md: 3 } }}>
            <Typography variant="h6" gutterBottom>
              Parties
            </Typography>
            <Stack spacing={1}>
              {envelope.parties.map((party) => (
                <Stack
                  key={party.role}
                  direction="row"
                  justifyContent="space-between"
                  alignItems="center"
                >
                  <Typography>
                    {party.role === 'LANDLORD' ? 'Landlord' : 'Tenant'}
                  </Typography>
                  <Typography color="text.secondary">
                    {party.status === 'SIGNED'
                      ? 'Signed ' + formatDate(party.signedAt)
                      : party.status === 'VIEWED'
                        ? 'Viewed'
                        : party.status === 'DECLINED'
                          ? 'Declined'
                          : 'Not yet signed'}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          </Paper>

          {signMessage && <Alert severity="success">{signMessage}</Alert>}
          {signError && <Alert severity="error">{signError}</Alert>}

          {alreadySigned && (
            <Alert severity="success">
              This document is complete. Keep this page or print it for your records; the
              link stays readable but can no longer be signed.
            </Alert>
          )}
          {alreadyDeclined && (
            <Alert severity="warning">
              You declined this document. Contact the property manager if that was a mistake.
            </Alert>
          )}
          {!signable && !alreadySigned && !alreadyDeclined && (
            <Alert severity="info">
              This document can no longer be signed. Contact the property manager if you
              need a new link.
            </Alert>
          )}

          {signable && (
            <Paper sx={{ p: { xs: 2, md: 3 } }}>
              <Typography variant="h6" gutterBottom>
                Sign
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Type your full name exactly as it appears above. Your typed name, the time,
                and network details are recorded with the signature.
              </Typography>
              <TextField
                fullWidth
                label="Your full name"
                value={typedName}
                onChange={(event) => setTypedName(event.target.value)}
                autoComplete="name"
                disabled={signing}
                sx={{ mb: 2 }}
              />
              <FormControlLabel
                control={
                  <Checkbox
                    checked={consent}
                    onChange={(event) => setConsent(event.target.checked)}
                    disabled={signing}
                  />
                }
                label="I agree to sign this document electronically and to the use of my typed name as my signature."
              />
              <Divider sx={{ my: 2 }} />
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <Button
                  variant="contained"
                  size="large"
                  onClick={() => void handleSign()}
                  disabled={!canSubmit}
                >
                  {signing ? 'Recording…' : 'Sign document'}
                </Button>
                <Button
                  color="inherit"
                  onClick={() => setDeclineOpen(true)}
                  disabled={signing}
                >
                  Decline to sign
                </Button>
              </Stack>
            </Paper>
          )}

          <Typography variant="caption" color="text.secondary" textAlign="center">
            This page is a plain-language electronic signature record, not legal advice.
            Link expires {formatDate(envelope.expiresAt)}.
          </Typography>
        </Stack>
      </Container>

      <Dialog open={declineOpen} onClose={() => setDeclineOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Decline this document?</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            The property manager will see that you declined. You can add a reason, but it
            is optional.
          </Typography>
          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Reason (optional)"
            value={declineReason}
            onChange={(event) => setDeclineReason(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeclineOpen(false)} disabled={signing}>
            Keep reviewing
          </Button>
          <Button color="error" onClick={() => void handleDecline()} disabled={signing}>
            Decline
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
