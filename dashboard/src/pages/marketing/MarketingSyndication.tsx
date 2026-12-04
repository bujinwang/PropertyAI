import React, { useEffect, useState } from 'react';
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
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  CloudUpload as PublishIcon,
  LinkOff as WithdrawIcon,
  OpenInNew as OpenInNewIcon,
  Refresh as RefreshIcon,
} from '@mui/icons-material';
import { getRentals, type Rental } from '../../services/rentalService';
import {
  createChannel,
  getChannels,
  getPerformance,
  listPublications,
  publishListing,
  withdrawListing,
  type ChannelPerformance,
  type CreateChannelPayload,
  type ListingEventType,
  type ListingPublication,
  type PublicationActionResult,
  type PublicationStatus,
  type SyndicationChannel,
  type SyndicationChannelStatus,
  type SyndicationPerformance,
} from '../../services/syndicationService';
import { useAuth } from '../../contexts/AuthContext';

type ActionSeverity = 'success' | 'info' | 'warning' | 'error';

type ChipColor =
  | 'default'
  | 'primary'
  | 'secondary'
  | 'error'
  | 'info'
  | 'success'
  | 'warning';

interface ActionMessage {
  severity: ActionSeverity;
  message: string;
}

interface WithdrawTarget {
  publication: ListingPublication;
  platformName: string;
}

interface ChannelRow {
  platformId: string;
  channel: SyndicationChannel | null;
  publication: ListingPublication | null;
}

const EVENT_TYPES: ListingEventType[] = ['VIEW', 'INQUIRY', 'SAVED', 'SHARE'];

const EVENT_LABELS: Record<ListingEventType, string> = {
  VIEW: 'Views',
  INQUIRY: 'Inquiries',
  SAVED: 'Saved',
  SHARE: 'Shares',
};

const DAY_OPTIONS = [7, 30, 90];

const PUBLICATION_STATUS: Record<PublicationStatus, { label: string; color: ChipColor }> = {
  PUBLISHED: { label: 'Published', color: 'success' },
  FAILED: { label: 'Failed', color: 'error' },
  WITHDRAWN: { label: 'Withdrawn', color: 'default' },
  PENDING: { label: 'Pending', color: 'warning' },
};

const CHANNEL_STATUS: Record<SyndicationChannelStatus, { label: string; color: ChipColor }> = {
  CONNECTED: { label: 'Connected', color: 'success' },
  DISCONNECTED: { label: 'Disconnected', color: 'default' },
  ERROR: { label: 'Error', color: 'error' },
  SYNCING: { label: 'Syncing', color: 'info' },
};

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const EMPTY_ADD_FORM: CreateChannelPayload = {
  name: '',
  feedEndpoint: '',
  apiSecret: '',
};

function rentalLabel(rental: Rental): string {
  const location = [rental.address, rental.city, rental.state].filter(Boolean).join(', ');
  if (rental.title && location) return rental.title + ' — ' + location;
  return rental.title || location || rental.id;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString();
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}

function formatFee(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return currency.format(value) + '/mo';
}

interface ErrorEnvelope {
  response?: { status?: number; data?: unknown };
  message?: unknown;
}

function errorMessage(error: unknown, fallback: string): string {
  const candidate = error as ErrorEnvelope | null;
  const body = candidate?.response?.data;

  if (body && typeof body === 'object') {
    const record = body as { error?: unknown; message?: unknown };
    if (record.error && typeof record.error === 'object') {
      const nested = record.error as { message?: unknown };
      if (typeof nested.message === 'string' && nested.message.trim() !== '') {
        return nested.message;
      }
    }
    if (typeof record.message === 'string' && record.message.trim() !== '') {
      return record.message;
    }
  }

  const status = candidate?.response?.status;
  if (status === 403) return 'You do not have permission to perform this action.';
  if (status === 404) return 'The requested syndication record could not be found.';
  if (status === 409) return 'That change conflicts with the current syndication state.';

  if (candidate && typeof candidate.message === 'string' && candidate.message.trim() !== '') {
    return candidate.message;
  }
  return fallback;
}

function publishBlockReason(
  channel: SyndicationChannel | null,
  rental: Rental | undefined
): string | null {
  if (!channel) return 'No channel configuration is available for this platform.';
  if (!rental) return 'Select a rental first.';
  if (rental.status !== 'ACTIVE') {
    return 'Only ACTIVE rentals can be published; this rental is ' + rental.status + '.';
  }
  if (!channel.enabled) return 'This channel is disabled.';
  if (!channel.feedConfigured) return 'This channel has no feed configured.';
  return null;
}

function resultMessage(
  result: PublicationActionResult,
  successMessage: string
): ActionMessage {
  switch (result.outcome) {
    case 'success':
      return { severity: 'success', message: successMessage };
    case 'conflict':
      return { severity: 'warning', message: result.message };
    case 'unavailable':
      return { severity: 'warning', message: result.message };
    case 'forbidden':
      return { severity: 'error', message: result.message };
    case 'notFound':
      return { severity: 'error', message: result.message };
    case 'error':
      return { severity: 'error', message: result.message };
  }
}

const MarketingSyndication: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [rentals, setRentals] = useState<Rental[]>([]);
  const [rentalsLoading, setRentalsLoading] = useState(true);
  const [rentalsError, setRentalsError] = useState<string | null>(null);

  const [rentalId, setRentalId] = useState('');
  const [days, setDays] = useState(30);
  const [reloadKey, setReloadKey] = useState(0);

  const [channels, setChannels] = useState<SyndicationChannel[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(true);
  const [channelsError, setChannelsError] = useState<string | null>(null);

  const [publications, setPublications] = useState<ListingPublication[]>([]);
  const [publicationsLoading, setPublicationsLoading] = useState(false);
  const [publicationsError, setPublicationsError] = useState<string | null>(null);

  const [performance, setPerformance] = useState<SyndicationPerformance | null>(null);
  const [performanceLoading, setPerformanceLoading] = useState(false);
  const [performanceError, setPerformanceError] = useState<string | null>(null);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<ActionMessage | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<WithdrawTarget | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addForm, setAddForm] = useState<CreateChannelPayload>(EMPTY_ADD_FORM);
  const [addErrors, setAddErrors] = useState<string[]>([]);
  const [addResult, setAddResult] = useState<ActionMessage | null>(null);
  const [creating, setCreating] = useState(false);

  const selectedRental = rentals.find((rental) => rental.id === rentalId);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setRentalsLoading(true);
      try {
        const response = await getRentals();
        if (!cancelled) {
          setRentals(response.data ?? []);
          setRentalsError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setRentalsError(errorMessage(error, 'Failed to load rentals'));
        }
      } finally {
        if (!cancelled) setRentalsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Channels are global configuration, so they load even before a rental is
  // chosen. Re-running on rentalId keeps the page in step when the operator
  // switches rentals.
  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setChannelsLoading(true);
      try {
        const rows = await getChannels();
        if (!cancelled) {
          setChannels(rows);
          setChannelsError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setChannelsError(errorMessage(error, 'Failed to load syndication channels'));
        }
      } finally {
        if (!cancelled) setChannelsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [rentalId, reloadKey]);

  useEffect(() => {
    if (!rentalId) {
      setPublications([]);
      setPublicationsError(null);
      setPublicationsLoading(false);
      return;
    }

    let cancelled = false;

    const load = async () => {
      setPublicationsLoading(true);
      try {
        const items = await listPublications(rentalId);
        if (!cancelled) {
          setPublications(items);
          setPublicationsError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setPublicationsError(errorMessage(error, 'Failed to load rental publications'));
        }
      } finally {
        if (!cancelled) setPublicationsLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [rentalId, reloadKey]);

  useEffect(() => {
    if (!rentalId) {
      setPerformance(null);
      setPerformanceError(null);
      setPerformanceLoading(false);
      return;
    }

    let cancelled = false;

    const load = async () => {
      setPerformanceLoading(true);
      try {
        const data = await getPerformance(rentalId, days);
        if (!cancelled) {
          setPerformance(data);
          setPerformanceError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setPerformanceError(errorMessage(error, 'Failed to load listing performance'));
        }
      } finally {
        if (!cancelled) setPerformanceLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [rentalId, days, reloadKey]);

  const refresh = () => setReloadKey((current) => current + 1);

  const handleRentalChange = (value: string) => {
    setRentalId(value);
    setActionMessage(null);
    // Drop the previous rental's ledger immediately so a failed load can never
    // attach its publications to the newly selected rental.
    setPublications([]);
    setPublicationsError(null);
    setPerformance(null);
    setPerformanceError(null);
  };

  const handlePublish = async (channel: SyndicationChannel) => {
    if (!rentalId || busyKey) return;

    setBusyKey('publish:' + channel.id);
    setActionMessage(null);
    try {
      const result = await publishListing(rentalId, channel.id);
      setActionMessage(resultMessage(result, 'Published to ' + channel.name + '.'));
      // A 502 still writes a FAILED attempt and a 409 can follow a concurrent
      // change, so re-read the ledger for anything except auth/not-found.
      if (result.outcome !== 'forbidden' && result.outcome !== 'notFound') refresh();
    } catch (error) {
      setActionMessage({
        severity: 'error',
        message: errorMessage(error, 'Failed to publish listing'),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleWithdraw = async () => {
    const target = withdrawTarget;
    if (!target || !rentalId || busyKey) return;

    setBusyKey('withdraw:' + target.publication.platformId);
    setActionMessage(null);
    try {
      const result = await withdrawListing(rentalId, target.publication.platformId);
      setActionMessage(
        resultMessage(result, 'Withdrew the listing from ' + target.platformName + '.')
      );
      // Close the confirmation so the outcome alert is visible; a 502 keeps
      // the row PUBLISHED with lastError, which the refresh picks up.
      setWithdrawTarget(null);
      if (result.outcome !== 'forbidden' && result.outcome !== 'notFound') refresh();
    } catch (error) {
      setWithdrawTarget(null);
      setActionMessage({
        severity: 'error',
        message: errorMessage(error, 'Failed to withdraw publication'),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openAddDialog = () => {
    setAddForm(EMPTY_ADD_FORM);
    setAddErrors([]);
    setAddResult(null);
    setAddOpen(true);
  };

  const closeAddDialog = () => {
    if (!creating) setAddOpen(false);
  };

  const submitAddChannel = async () => {
    const errors: string[] = [];
    const name = addForm.name.trim();
    const feedEndpoint = addForm.feedEndpoint.trim();
    const apiSecret = addForm.apiSecret.trim();

    if (!name) {
      errors.push('Channel name is required.');
    } else if (name.length < 2 || name.length > 80) {
      errors.push('Channel name must be between 2 and 80 characters.');
    }
    if (!feedEndpoint) {
      errors.push('Feed endpoint is required.');
    } else if (!/^https:\/\/[^\s]+$/i.test(feedEndpoint)) {
      errors.push('Feed endpoint must be an https:// URL.');
    }
    if (!apiSecret) {
      errors.push('Signing secret is required.');
    } else if (apiSecret.length < 16) {
      errors.push('Signing secret must be at least 16 characters.');
    }

    if (errors.length > 0) {
      setAddErrors(errors);
      return;
    }

    setCreating(true);
    setAddErrors([]);
    setAddResult(null);

    try {
      const result = await createChannel({ name, feedEndpoint, apiSecret });
      switch (result.outcome) {
        case 'success':
          setAddOpen(false);
          setActionMessage({
            severity: 'success',
            message:
              'Channel "' +
              name +
              '" added. It stays disconnected until its first successful publish.',
          });
          refresh();
          break;
        case 'conflict':
          setAddResult({ severity: 'warning', message: result.message });
          break;
        case 'invalid':
          setAddErrors([result.message]);
          break;
        case 'forbidden':
          setAddResult({ severity: 'error', message: result.message });
          break;
        case 'error':
          setAddResult({ severity: 'error', message: result.message });
          break;
      }
    } catch (error) {
      setAddResult({
        severity: 'error',
        message: errorMessage(error, 'Failed to add channel'),
      });
    } finally {
      setCreating(false);
    }
  };

  const channelIds = new Set(channels.map((channel) => channel.id));
  const publicationByPlatform = new Map(
    publications.map((publication) => [publication.platformId, publication])
  );

  const channelRows: ChannelRow[] = channels.map((channel) => ({
    platformId: channel.id,
    channel,
    publication: publicationByPlatform.get(channel.id) ?? null,
  }));
  for (const publication of publications) {
    if (!channelIds.has(publication.platformId)) {
      channelRows.push({
        platformId: publication.platformId,
        channel: null,
        publication,
      });
    }
  }

  const channelName = (platformId: string): string => {
    const match = channels.find((channel) => channel.id === platformId);
    return match?.name ?? platformId;
  };

  const performanceRows: ChannelPerformance[] = [];
  const channelsWithoutDataSet = new Set(performance?.channelsWithoutData ?? []);
  if (performance) {
    const represented = new Set(performance.byChannel.map((row) => row.platformId));
    performanceRows.push(...performance.byChannel);
    for (const platformId of performance.channelsWithoutData) {
      if (!represented.has(platformId)) {
        performanceRows.push({
          platformId,
          name: channelName(platformId),
          VIEW: 0,
          INQUIRY: 0,
          SAVED: 0,
          SHARE: 0,
          lastEventAt: null,
        });
      }
    }
  }

  const withdrawnPlatformName = withdrawTarget?.platformName ?? '';

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={2}
        alignItems={{ xs: 'stretch', sm: 'center' }}
        justifyContent="space-between"
        sx={{ mb: 2 }}
      >
        <Box>
          <Typography variant="h4" component="h1" gutterBottom>
            Listing Syndication
          </Typography>
          <Typography variant="body1" color="text.secondary">
            Publish a rental to your configured channels, withdraw a live publication, and read
            back the inquiry activity each channel reports.
          </Typography>
        </Box>
        {isAdmin && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={openAddDialog}>
            Add channel
          </Button>
        )}
      </Stack>

      {rentalsError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {rentalsError}
        </Alert>
      )}

      {rentalsLoading ? (
        <Box display="flex" alignItems="center" gap={1} py={2} role="status">
          <CircularProgress size={22} />
          <Typography>Loading rentals...</Typography>
        </Box>
      ) : rentals.length === 0 ? (
        <Alert severity="info" sx={{ mb: 2 }}>
          No rentals are available to syndicate. Create a rental first.
        </Alert>
      ) : (
        <FormControl size="small" sx={{ minWidth: 360, mb: 2 }}>
          <InputLabel id="syndication-rental-label">Rental</InputLabel>
          <Select
            labelId="syndication-rental-label"
            label="Rental"
            value={rentalId}
            onChange={(event) => handleRentalChange(event.target.value)}
          >
            <MenuItem value="" disabled>
              Select a rental
            </MenuItem>
            {rentals.map((rental) => (
              <MenuItem key={rental.id} value={rental.id}>
                {rentalLabel(rental)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      )}

      {!rentalId && !rentalsLoading && rentals.length > 0 && (
        <Paper variant="outlined" sx={{ p: 3, mb: 3, textAlign: 'center' }}>
          <Typography variant="subtitle1" gutterBottom>
            No rental selected
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Choose a rental above to load its publications and listing performance. Channel setup
            below is shared across rentals.
          </Typography>
        </Paper>
      )}

      {actionMessage && (
        <Alert
          severity={actionMessage.severity}
          onClose={() => setActionMessage(null)}
          sx={{ mb: 2 }}
        >
          {actionMessage.message}
        </Alert>
      )}

      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          alignItems={{ xs: 'stretch', sm: 'center' }}
          justifyContent="space-between"
          sx={{ mb: 1 }}
        >
          <Box>
            <Typography variant="subtitle1">Channels</Typography>
            <Typography variant="body2" color="text.secondary">
              Channel configuration is shared across rentals. Publications below belong to the
              selected rental.
            </Typography>
          </Box>
          <Button size="small" startIcon={<RefreshIcon />} onClick={refresh}>
            Refresh
          </Button>
        </Stack>

        {channelsError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {channelsError}
          </Alert>
        )}

        {publicationsError && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {publicationsError}
          </Alert>
        )}

        {publicationsLoading && (
          <Box display="flex" alignItems="center" gap={1} py={1} role="status">
            <CircularProgress size={18} />
            <Typography variant="body2">Loading publications...</Typography>
          </Box>
        )}

        {channelsLoading && channelRows.length === 0 ? (
          <Box display="flex" alignItems="center" gap={1} py={3} role="status">
            <CircularProgress size={20} />
            <Typography>Loading channels...</Typography>
          </Box>
        ) : channels.length === 0 && !channelsError ? (
          <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
            <Typography variant="subtitle1" gutterBottom>
              No channels configured yet
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {isAdmin
                ? 'Use Add channel to connect the first marketplace with its feed endpoint and signing secret.'
                : 'No syndication channels are configured. Ask an administrator to add one.'}
            </Typography>
          </Paper>
        ) : channelRows.length === 0 ? null : (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Channel</TableCell>
                  <TableCell>Enabled</TableCell>
                  <TableCell>Feed</TableCell>
                  <TableCell>Last sync</TableCell>
                  <TableCell>Monthly fee</TableCell>
                  <TableCell>Publication</TableCell>
                  <TableCell align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {channelRows.map((row) => {
                  const channel = row.channel;
                  const publication = row.publication;
                  const publicationMeta = publication
                    ? PUBLICATION_STATUS[publication.status]
                    : null;
                  const blockReason = channel
                    ? publishBlockReason(channel, selectedRental)
                    : 'No channel configuration is available for this platform.';
                  const publishBusy = channel
                    ? busyKey === 'publish:' + channel.id
                    : false;
                  const withdrawBusy = busyKey === 'withdraw:' + row.platformId;

                  return (
                    <TableRow key={row.platformId} hover>
                      <TableCell>
                        <Typography variant="body2">
                          {channel?.name ?? publication?.platform.name ?? row.platformId}
                        </Typography>
                        {channel && (
                          <Chip
                            size="small"
                            variant="outlined"
                            label={CHANNEL_STATUS[channel.status].label}
                            color={CHANNEL_STATUS[channel.status].color}
                            sx={{ mt: 0.5 }}
                          />
                        )}
                      </TableCell>
                      <TableCell>
                        {channel ? (
                          <Chip
                            size="small"
                            label={channel.enabled ? 'Enabled' : 'Disabled'}
                            color={channel.enabled ? 'success' : 'default'}
                          />
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>
                        {channel ? (
                          <Chip
                            size="small"
                            label={channel.feedConfigured ? 'Feed configured' : 'Feed not configured'}
                            color={channel.feedConfigured ? 'success' : 'warning'}
                            variant={channel.feedConfigured ? 'filled' : 'outlined'}
                          />
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>{formatDateTime(channel?.lastSync)}</TableCell>
                      <TableCell>{formatFee(channel?.monthlyFee)}</TableCell>
                      <TableCell>
                        {publication && publicationMeta ? (
                          <Box>
                            <Chip
                              size="small"
                              label={publicationMeta.label}
                              color={publicationMeta.color}
                            />
                            {publication.externalUrl && (
                              <Box sx={{ mt: 0.5 }}>
                                <Link
                                  href={publication.externalUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  variant="body2"
                                  sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
                                >
                                  View listing
                                  <OpenInNewIcon fontSize="inherit" />
                                </Link>
                              </Box>
                            )}
                            {publication.lastError && (
                              <Typography
                                variant="caption"
                                color="error"
                                sx={{ display: 'block', mt: 0.5 }}
                              >
                                Last error: {publication.lastError}
                              </Typography>
                            )}
                            {publication.status === 'PENDING' && (
                              <Typography
                                variant="caption"
                                color="text.secondary"
                                sx={{ display: 'block', mt: 0.5 }}
                              >
                                Awaiting feed response.
                              </Typography>
                            )}
                            {publication.lastAttemptAt && (
                              <Typography
                                variant="caption"
                                color="text.secondary"
                                sx={{ display: 'block', mt: 0.5 }}
                              >
                                Last attempt: {formatDateTime(publication.lastAttemptAt)}
                              </Typography>
                            )}
                          </Box>
                        ) : (
                          <Typography variant="body2" color="text.secondary">
                            Not published
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">
                        <Stack direction="row" spacing={1} justifyContent="flex-end">
                          {channel &&
                            (blockReason ? (
                              <Tooltip title={blockReason}>
                                <span style={{ display: 'inline-flex' }}>
                                  <Button
                                    size="small"
                                    variant="outlined"
                                    startIcon={<PublishIcon />}
                                    disabled
                                  >
                                    Publish
                                  </Button>
                                </span>
                              </Tooltip>
                            ) : (
                              <Button
                                size="small"
                                variant="outlined"
                                startIcon={<PublishIcon />}
                                onClick={() => handlePublish(channel)}
                                disabled={busyKey !== null}
                              >
                                {publishBusy ? 'Publishing...' : 'Publish'}
                              </Button>
                            ))}
                          {publication && publication.status === 'PUBLISHED' && (
                            <Button
                              size="small"
                              color="warning"
                              startIcon={<WithdrawIcon />}
                              onClick={() =>
                                setWithdrawTarget({
                                  publication,
                                  platformName:
                                    channel?.name ?? publication.platform.name,
                                })
                              }
                              disabled={busyKey !== null}
                            >
                              {withdrawBusy ? 'Withdrawing...' : 'Withdraw'}
                            </Button>
                          )}
                        </Stack>
                        {channel && blockReason && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: 'block', mt: 0.5, maxWidth: 220 }}
                          >
                            {blockReason}
                          </Typography>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      {rentalId && (
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={2}
            alignItems={{ xs: 'stretch', sm: 'center' }}
            justifyContent="space-between"
            sx={{ mb: 2 }}
          >
            <Box>
              <Typography variant="subtitle1">Listing performance</Typography>
              <Typography variant="body2" color="text.secondary">
                Activity the channels reported back for this rental.
              </Typography>
            </Box>
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <InputLabel id="syndication-window-label">Window</InputLabel>
              <Select
                labelId="syndication-window-label"
                label="Window"
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
              >
                {DAY_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>
                    Last {option} days
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>

          {performanceError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {performanceError}
            </Alert>
          )}

          {performanceLoading ? (
            <Box display="flex" alignItems="center" gap={1} py={3} role="status">
              <CircularProgress size={20} />
              <Typography>Loading listing performance...</Typography>
            </Box>
          ) : performance ? (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Window: {formatDate(performance.window.from)} &ndash;{' '}
                {formatDate(performance.window.to)} ({performance.window.days} days)
              </Typography>

              {performanceRows.length === 0 ? (
                <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
                  <Typography variant="body2" color="text.secondary">
                    No listing performance events were reported in this window.
                  </Typography>
                </Paper>
              ) : (
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Channel</TableCell>
                        {EVENT_TYPES.map((type) => (
                          <TableCell key={type} align="right">
                            {EVENT_LABELS[type]}
                          </TableCell>
                        ))}
                        <TableCell>Last event</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      <TableRow sx={{ '& td': { fontWeight: 600 } }}>
                        <TableCell>All channels</TableCell>
                        {EVENT_TYPES.map((type) => (
                          <TableCell key={type} align="right">
                            {performance.totals[type]}
                          </TableCell>
                        ))}
                        <TableCell>{'—'}</TableCell>
                      </TableRow>
                      {performanceRows.map((row) => {
                        const notReporting = channelsWithoutDataSet.has(row.platformId);
                        return (
                          <TableRow key={row.platformId} hover>
                            <TableCell>
                              <Box
                                sx={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 1,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <Typography variant="body2">{row.name}</Typography>
                                {notReporting && (
                                  <Chip
                                    size="small"
                                    variant="outlined"
                                    label="Not reporting"
                                  />
                                )}
                              </Box>
                            </TableCell>
                            {EVENT_TYPES.map((type) => (
                              <TableCell key={type} align="right">
                                {notReporting ? '—' : row[type]}
                              </TableCell>
                            ))}
                            <TableCell>
                              {notReporting ? '—' : formatDateTime(row.lastEventAt)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}

              {performance.note && (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: 'block', mt: 1 }}
                >
                  {performance.note}
                </Typography>
              )}
            </>
          ) : null}
        </Paper>
      )}

      <Dialog open={addOpen} onClose={closeAddDialog} maxWidth="sm" fullWidth>
        <DialogTitle>Add syndication channel</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            The channel starts disconnected and connects after its first successful publish. The
            signing secret is sent once and never shown again.
          </Typography>

          {addErrors.length > 0 && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {addErrors.map((message) => (
                <Typography key={message} variant="body2">
                  {message}
                </Typography>
              ))}
            </Alert>
          )}

          {addResult && (
            <Alert severity={addResult.severity} sx={{ mb: 2 }}>
              {addResult.message}
            </Alert>
          )}

          <TextField
            fullWidth
            margin="normal"
            label="Channel name"
            value={addForm.name}
            onChange={(event) =>
              setAddForm((current) => ({ ...current, name: event.target.value }))
            }
            disabled={creating}
            required
          />
          <TextField
            fullWidth
            margin="normal"
            label="Feed endpoint"
            placeholder="https://feeds.example.com/listings"
            helperText="HTTPS URL the backend posts this channel's listing feed to."
            value={addForm.feedEndpoint}
            onChange={(event) =>
              setAddForm((current) => ({ ...current, feedEndpoint: event.target.value }))
            }
            disabled={creating}
            required
          />
          <TextField
            fullWidth
            margin="normal"
            label="Signing secret"
            type="password"
            helperText="At least 16 characters. Used to sign outbound feed requests."
            value={addForm.apiSecret}
            onChange={(event) =>
              setAddForm((current) => ({ ...current, apiSecret: event.target.value }))
            }
            disabled={creating}
            required
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeAddDialog} disabled={creating}>
            Cancel
          </Button>
          <Button variant="contained" onClick={submitAddChannel} disabled={creating}>
            {creating ? 'Adding...' : 'Add channel'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog
        open={withdrawTarget !== null}
        onClose={() => {
          if (!busyKey) setWithdrawTarget(null);
        }}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Withdraw publication?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">
            This withdraws the listing from {withdrawnPlatformName}. The channel keeps its
            configuration, so you can publish again later.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() => setWithdrawTarget(null)}
            disabled={busyKey !== null}
          >
            Cancel
          </Button>
          <Button
            color="warning"
            variant="contained"
            onClick={handleWithdraw}
            disabled={busyKey !== null}
          >
            {busyKey && withdrawTarget && busyKey === 'withdraw:' + withdrawTarget.publication.platformId
              ? 'Withdrawing...'
              : 'Withdraw'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default MarketingSyndication;
