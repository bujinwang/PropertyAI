import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { ChipProps } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import SendIcon from '@mui/icons-material/Send';
import {
  createEnvelope,
  getCertificate,
  listEnvelopes,
  signAsLandlord,
  voidEnvelope,
} from '../services/esignService';
import type {
  CertificateChecks,
  Envelope,
  EnvelopePartyStatus,
  EnvelopeStatus,
  SigningInvitation,
} from '../services/esignService';

interface ESignPanelProps {
  leaseId: string;
  showToast?: (message: string, severity: 'success' | 'error') => void;
}

interface StoredUser {
  id?: string;
  role?: string;
  email?: string;
}

interface CertificateView {
  certificate: string;
  certificateHash: string;
  valid: boolean;
  checks: CertificateChecks;
}

/** Read the dashboard session user without trusting a malformed cache entry. */
const readStoredUser = (): StoredUser | null => {
  try {
    const raw = window.localStorage.getItem('user');
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as StoredUser;
  } catch {
    return null;
  }
};

const formatTimestamp = (value?: string): string => {
  if (!value) return 'Unknown';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const envelopeStatusColor = (status: EnvelopeStatus): ChipProps['color'] => {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'SENT':
      return 'warning';
    case 'DECLINED':
      return 'error';
    default:
      return 'default';
  }
};

const partyStatusColor = (status: EnvelopePartyStatus): ChipProps['color'] => {
  switch (status) {
    case 'SIGNED':
      return 'success';
    case 'VIEWED':
      return 'info';
    case 'DECLINED':
      return 'error';
    default:
      return 'default';
  }
};

const roleLabel = (role: 'TENANT' | 'LANDLORD'): string =>
  role === 'LANDLORD' ? 'Landlord' : 'Tenant';

export default function ESignPanel({ leaseId, showToast }: ESignPanelProps) {
  const [envelopes, setEnvelopes] = useState<Envelope[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<SigningInvitation | null>(null);

  const [signTarget, setSignTarget] = useState<Envelope | null>(null);
  const [typedName, setTypedName] = useState('');
  const [consent, setConsent] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  const [voidTarget, setVoidTarget] = useState<Envelope | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  const [certificates, setCertificates] = useState<
    Record<string, CertificateView>
  >({});
  const [certificateErrors, setCertificateErrors] = useState<
    Record<string, string>
  >({});
  const [certificateLoadingId, setCertificateLoadingId] = useState<
    string | null
  >(null);

  const [currentUser] = useState<StoredUser | null>(readStoredUser);

  // The list call is the only thing that happens on mount; no envelope is
  // created, signed, or voided as a side effect of opening the lease.
  const load = useCallback(
    async (showSpinner = true) => {
      if (showSpinner) setLoading(true);
      setLoadError(null);
      const result = await listEnvelopes(leaseId);
      if (result.kind === 'success') {
        setEnvelopes(result.items);
      } else {
        setLoadError(result.message);
      }
      if (showSpinner) setLoading(false);
    },
    [leaseId]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    setCreating(true);
    setCreateError(null);
    setInvitation(null);
    const result = await createEnvelope(leaseId);
    if (result.kind === 'success') {
      // The token lives only in this component state and the returned URL.
      // It is never written to localStorage, sessionStorage, or the route so
      // the dashboard cannot replay it later.
      setInvitation(result.invitation);
      showToast?.(
        'Signing envelope created. Share the one-time link with the tenant.',
        'success'
      );
      await load(false);
    } else {
      setCreateError(result.message);
    }
    setCreating(false);
  };

  const handleCopyInvitation = async () => {
    if (!invitation) return;
    try {
      if (!navigator.clipboard) throw new Error('Clipboard is unavailable.');
      await navigator.clipboard.writeText(invitation.url);
      showToast?.('Signing link copied.', 'success');
    } catch {
      showToast?.(
        'Could not copy automatically. Select the link and copy it manually.',
        'error'
      );
    }
  };

  const openSignDialog = (envelope: Envelope) => {
    setSignTarget(envelope);
    setTypedName('');
    setConsent(false);
    setSignError(null);
  };

  const closeSignDialog = () => {
    if (signing) return;
    setSignTarget(null);
    setSignError(null);
  };

  const handleSign = async () => {
    if (!signTarget || !consent || typedName.trim() === '') return;
    setSigning(true);
    setSignError(null);
    const result = await signAsLandlord(
      leaseId,
      signTarget.id,
      typedName.trim()
    );
    if (result.kind === 'success') {
      showToast?.('Lease countersigned.', 'success');
      setSignTarget(null);
      setTypedName('');
      setConsent(false);
      // A new signature invalidates any certificate previously shown.
      setCertificates({});
      await load(false);
    } else {
      setSignError(result.message);
    }
    setSigning(false);
  };

  const openVoidDialog = (envelope: Envelope) => {
    setVoidTarget(envelope);
    setVoidReason('');
    setVoidError(null);
  };

  const closeVoidDialog = () => {
    if (voiding) return;
    setVoidTarget(null);
    setVoidError(null);
  };

  const handleVoid = async () => {
    if (!voidTarget || voidReason.trim() === '') return;
    setVoiding(true);
    setVoidError(null);
    const result = await voidEnvelope(
      leaseId,
      voidTarget.id,
      voidReason.trim()
    );
    if (result.kind === 'success') {
      showToast?.('Signing envelope voided.', 'success');
      setVoidTarget(null);
      setVoidReason('');
      setCertificates({});
      await load(false);
    } else {
      setVoidError(result.message);
    }
    setVoiding(false);
  };

  const handleLoadCertificate = async (envelopeId: string) => {
    setCertificateLoadingId(envelopeId);
    setCertificateErrors((previous) => {
      const next = { ...previous };
      delete next[envelopeId];
      return next;
    });

    const result = await getCertificate(leaseId, envelopeId);

    if (result.kind === 'success') {
      setCertificates((previous) => ({
        ...previous,
        [envelopeId]: {
          certificate: result.certificate,
          certificateHash: result.certificateHash,
          valid: result.valid,
          checks: result.checks,
        },
      }));
    } else {
      setCertificateErrors((previous) => ({
        ...previous,
        [envelopeId]: result.message,
      }));
    }
    setCertificateLoadingId(null);
  };

  const userEmail = currentUser?.email?.toLowerCase();

  const isLandlordViewer = (envelope: Envelope): boolean => {
    const landlord = envelope.parties.find(
      (party) => party.role === 'LANDLORD'
    );
    if (!landlord) return false;
    // The backend only accepts a countersignature from the row whose signerId
    // matches the JWT, so showing the button to any other operator would be a
    // guaranteed 403. Prefer the id; keep email as a fallback for rows created
    // before signerId was exposed.
    if (landlord.signerId) {
      return Boolean(currentUser?.id && landlord.signerId === currentUser.id);
    }
    const landlordEmail = landlord.signerEmail?.toLowerCase();
    return Boolean(userEmail && landlordEmail && userEmail === landlordEmail);
  };

  return (
    <Box aria-label="lease e-signature panel">
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={2}
        justifyContent="space-between"
        alignItems={{ xs: 'flex-start', sm: 'center' }}
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h6" component="h2">
            Lease e-signature
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Send the lease to the tenant, countersign after they sign, and
            verify the stored signature record.
          </Typography>
        </Box>
        {!loading && !loadError && envelopes.length > 0 && (
          <Button
            variant="contained"
            startIcon={<SendIcon />}
            onClick={() => void handleCreate()}
            disabled={creating}
          >
            {creating ? 'Sending…' : 'Send for signature'}
          </Button>
        )}
      </Stack>

      {createError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {createError}
        </Alert>
      )}

      {invitation && (
        <Card
          variant="outlined"
          sx={{ mb: 2, borderColor: 'warning.main' }}
        >
          <CardContent>
            <Typography variant="subtitle1" gutterBottom>
              Tenant signing link
            </Typography>
            <Alert severity="warning" sx={{ mb: 2 }}>
              This link is shown only once. It is the tenant’s credential, so
              anyone who has it can sign as the tenant. Share it privately and
              do not save it in the dashboard.
            </Alert>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <TextField
                fullWidth
                size="small"
                label="Tenant signing link"
                value={invitation.url}
                slotProps={{
                  htmlInput: {
                    readOnly: true,
                    'aria-label': 'Tenant signing link',
                  },
                }}
              />
              <Button
                variant="outlined"
                startIcon={<ContentCopyIcon />}
                onClick={() => void handleCopyInvitation()}
                sx={{ flexShrink: 0 }}
              >
                Copy
              </Button>
            </Stack>
            <Typography
              variant="caption"
              color="text.secondary"
              component="p"
              sx={{ mt: 1 }}
            >
              Expires {formatTimestamp(invitation.expiresAt)} for{' '}
              {invitation.signerName}
              {invitation.signerEmail
                ? ' (' + invitation.signerEmail + ')'
                : ''}
              .
            </Typography>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <Box
          display="flex"
          justifyContent="center"
          alignItems="center"
          minHeight="160px"
        >
          <CircularProgress size={28} />
          <Typography variant="body2" sx={{ ml: 2 }}>
            Loading signing envelopes…
          </Typography>
        </Box>
      ) : (
        <>
          {loadError && (
            <Alert
              severity="error"
              sx={{ mb: 2 }}
              action={
                <Button
                  color="inherit"
                  size="small"
                  startIcon={<RefreshIcon />}
                  onClick={() => void load()}
                >
                  Retry
                </Button>
              }
            >
              {loadError}
            </Alert>
          )}

          {envelopes.length === 0 && !loadError && (
            <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
              <Typography variant="h6" gutterBottom>
                No signing envelope yet
              </Typography>
              <Typography
                variant="body2"
                color="text.secondary"
                sx={{ mb: 2, maxWidth: 560, mx: 'auto' }}
              >
                An e-signature envelope stores a hash of this lease, sends the
                tenant a one-time signing link, and records each party’s typed
                signature. Send it when the lease terms are final.
              </Typography>
              <Button
                variant="contained"
                startIcon={<SendIcon />}
                onClick={() => void handleCreate()}
                disabled={creating}
              >
                {creating ? 'Sending…' : 'Send for signature'}
              </Button>
            </Paper>
          )}

          {envelopes.map((envelope) => {
            const landlordParty = envelope.parties.find(
              (party) => party.role === 'LANDLORD'
            );
            const landlordAlreadySigned =
              landlordParty?.status === 'SIGNED';
            const canCountersign =
              envelope.status === 'SENT' &&
              !landlordAlreadySigned &&
              isLandlordViewer(envelope);
            const certificate = certificates[envelope.id];
            const certificateError = certificateErrors[envelope.id];

            return (
              <Card
                key={envelope.id}
                variant="outlined"
                sx={{ mb: 2 }}
                aria-label={'Signing envelope ' + envelope.id}
              >
                <CardContent>
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    justifyContent="space-between"
                    alignItems={{ xs: 'flex-start', sm: 'center' }}
                  >
                    <Typography variant="subtitle1" component="h3">
                      Signing envelope
                    </Typography>
                    <Chip
                      size="small"
                      label={envelope.status}
                      color={envelopeStatusColor(envelope.status)}
                    />
                  </Stack>

                  <Typography
                    variant="caption"
                    color="text.secondary"
                    component="p"
                    sx={{ mt: 0.5 }}
                  >
                    Sent {formatTimestamp(envelope.sentAt)} · Expires{' '}
                    {formatTimestamp(envelope.expiresAt)}
                    {envelope.completedAt
                      ? ' · Completed ' + formatTimestamp(envelope.completedAt)
                      : ''}
                    {envelope.declinedAt
                      ? ' · Declined ' + formatTimestamp(envelope.declinedAt)
                      : ''}
                    {envelope.voidedAt
                      ? ' · Voided ' + formatTimestamp(envelope.voidedAt)
                      : ''}
                  </Typography>

                  {envelope.voidReason && (
                    <Typography variant="body2" sx={{ mt: 1 }}>
                      Void reason: {envelope.voidReason}
                    </Typography>
                  )}

                  <Typography variant="subtitle2" sx={{ mt: 2 }}>
                    Parties
                  </Typography>
                  {envelope.parties.map((party) => (
                    <Box
                      key={party.id}
                      sx={{
                        py: 1,
                        borderBottom: '1px solid',
                        borderColor: 'divider',
                        '&:last-of-type': { borderBottom: 0 },
                      }}
                    >
                      <Stack
                        direction={{ xs: 'column', sm: 'row' }}
                        spacing={1}
                        alignItems={{ xs: 'flex-start', sm: 'center' }}
                      >
                        <Chip
                          size="small"
                          variant="outlined"
                          label={roleLabel(party.role)}
                        />
                        <Typography variant="body2" sx={{ flex: 1 }}>
                          {party.signerName}
                          {party.signerEmail
                            ? ' · ' + party.signerEmail
                            : ''}
                        </Typography>
                        <Chip
                          size="small"
                          label={party.status}
                          color={partyStatusColor(party.status)}
                        />
                      </Stack>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        component="p"
                      >
                        {party.viewedAt
                          ? 'Viewed ' + formatTimestamp(party.viewedAt)
                          : 'Not viewed yet'}
                        {party.signedAt
                          ? ' · Signed ' + formatTimestamp(party.signedAt)
                          : ''}
                        {party.declinedAt
                          ? ' · Declined ' + formatTimestamp(party.declinedAt)
                          : ''}
                      </Typography>
                    </Box>
                  ))}

                  <Stack
                    direction="row"
                    spacing={1}
                    sx={{ mt: 2 }}
                    flexWrap="wrap"
                  >
                    {canCountersign && (
                      <Button
                        variant="contained"
                        onClick={() => openSignDialog(envelope)}
                      >
                        Countersign
                      </Button>
                    )}
                    {envelope.status === 'SENT' && (
                      <Button
                        variant="outlined"
                        color="error"
                        onClick={() => openVoidDialog(envelope)}
                      >
                        Void
                      </Button>
                    )}
                    {envelope.status === 'COMPLETED' && (
                      <Button
                        variant="outlined"
                        onClick={() =>
                          void handleLoadCertificate(envelope.id)
                        }
                        disabled={certificateLoadingId === envelope.id}
                      >
                        {certificateLoadingId === envelope.id
                          ? 'Loading certificate…'
                          : certificate
                            ? 'Reload certificate'
                            : 'Certificate'}
                      </Button>
                    )}
                  </Stack>

                  {certificateError && (
                    <Alert severity="error" sx={{ mt: 1 }}>
                      {certificateError}
                    </Alert>
                  )}

                  {certificate && (
                    <Paper variant="outlined" sx={{ p: 2, mt: 1 }}>
                      <Stack
                        direction="row"
                        spacing={1}
                        alignItems="center"
                        flexWrap="wrap"
                      >
                        <Chip
                          size="small"
                          color={certificate.valid ? 'success' : 'error'}
                          label={
                            certificate.valid
                              ? 'Certificate valid'
                              : 'Certificate invalid'
                          }
                        />
                        <Typography variant="caption" color="text.secondary">
                          Content hash{' '}
                          {certificate.checks.contentHashMatches
                            ? 'matches'
                            : 'does not match'}
                          {' · '}Certificate hash{' '}
                          {certificate.checks.certificateHashMatches
                            ? 'matches'
                            : 'does not match'}
                        </Typography>
                      </Stack>
                      <Typography variant="subtitle2" sx={{ mt: 1.5 }}>
                        Certificate hash
                      </Typography>
                      <Box
                        component="code"
                        sx={{
                          display: 'block',
                          wordBreak: 'break-all',
                          fontSize: '0.8rem',
                        }}
                      >
                        {certificate.certificateHash}
                      </Box>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        component="p"
                        sx={{ mt: 1 }}
                      >
                        A valid certificate only proves that the stored lease
                        content and signatures match the recorded hashes. It
                        does not establish legal enforceability on its own.
                      </Typography>
                    </Paper>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </>
      )}

      <Dialog
        open={Boolean(signTarget)}
        onClose={closeSignDialog}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Countersign lease</DialogTitle>
        <DialogContent dividers>
          <Alert severity="warning" sx={{ mb: 2 }}>
            Typing your name below is an electronic signature. It carries the
            same intent and effect as signing on paper under the ESIGN Act and
            UETA. Do not sign on another person’s behalf.
          </Alert>
          <TextField
            fullWidth
            label="Type your full legal name"
            value={typedName}
            onChange={(event) => setTypedName(event.target.value)}
            disabled={signing}
            autoFocus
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
            label="I agree that typing my name is my electronic signature."
          />
          {signError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {signError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeSignDialog} disabled={signing}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void handleSign()}
            disabled={
              signing || !consent || typedName.trim() === ''
            }
          >
            {signing ? 'Signing…' : 'Sign and countersign'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={Boolean(voidTarget)}
        onClose={closeVoidDialog}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Void signing envelope</DialogTitle>
        <DialogContent dividers>
          <Alert severity="warning" sx={{ mb: 2 }}>
            Voiding stops this envelope. The tenant can no longer sign the
            current link, and this cannot be undone.
          </Alert>
          <TextField
            fullWidth
            multiline
            minRows={3}
            label="Reason for voiding"
            value={voidReason}
            onChange={(event) => setVoidReason(event.target.value)}
            disabled={voiding}
            autoFocus
          />
          {voidError && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {voidError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeVoidDialog} disabled={voiding}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color="error"
            onClick={() => void handleVoid()}
            disabled={voiding || voidReason.trim() === ''}
          >
            {voiding ? 'Voiding…' : 'Void envelope'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
